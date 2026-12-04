// tests/integration/readonly-api.test.ts
//
// The read-only API for a health system's own systems (B19, 2026-12-04; server/apiKeys.ts, server/apiV1.ts,
// shared/apiAccess.ts). Made-up people, three organizations and their labs on a fresh database, through the real routes.
// It checks:
//   0. the gap before: an outside system could read a lab only through a person's own sign-in session; no key existed
//   1. keys: an organization's owner makes one with their name and password again (none, or a wrong one, makes nothing and the
//      wrong one counts toward the lockout); the key is shown once, stored only as its SHA-256 with a 12-character prefix,
//      never listed or audited in full; expiry one year by default, two at most; chosen labs only from the organization;
//      an org admin, a lab's own admin, a Staff login, Veritas support (even holding org_owner), another organization's owner,
//      the demo and a signed-out request are refused, and nothing is stored
//   2. every endpoint's shape: each documented field (shared/apiAccess.ts API_ENDPOINTS) is in the live answer, and each answer
//      is the lab's own screen: readiness = the Inspection Readiness route, competency = the register's walk, coverage = the
//      cross-lab missing-studies list, QC = runs, rejections and open corrective actions (voided runs and superseded rules
//      left out), findings = the list's open and past-due rule with the owner's role and no text or names, documents = the
//      approved version, archived ones left out; paging and updated_since; bad parameters 400
//   3. reach: another organization's lab, a lab outside a chosen-labs key, a trial that has ended, a repository, a retired lab,
//      a standalone lab and an id that doesn't exist all answer 404 alike; a lab that leaves the organization drops out
//   4. who: a sign-in session is refused on /api/v1 (401), a key is refused on every other route (401), a key in the query is
//      not read; any method but GET answers 405 with or without a key and nothing changes; an unknown path 404
//   5. revoke and expiry: revoking asks the password again; a revoked key and an expired key answer 401; the key's maker no
//      longer being an owner leaves it working (decision), its organization gone ends it
//   6. rate limit: the 61st request in a minute answers 429 with Retry-After; another key is unaffected; wrong keys from one
//      address are slowed the same way
//   7. audit: make and revoke write audit_log rows (no key, no hash); every request a known key makes writes an api_key_uses
//      row (key, route, lab, answer, time) and last_used_at
//   8. nothing else changes and nothing leaks: another organization's records and any account name never appear in an answer
//  10. the security review's fixes (2026-12-04): a revoked, expired or orphaned key counts against its address and writes one
//      use-log row a minute at most; the address limit reads the last X-Forwarded-For entry and never holds back a good key; one
//      organization's keys share 120 requests a minute; competency and coverage are cached 60 seconds per organization and lab
//   9. purge and export: the three tables are classified; the orphan-lab purge and the organization's customer purge take
//      their rows; the key hash is never exported
// Run: rm -f .tmp-readonly-api.db && DB_PATH=.tmp-readonly-api.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/readonly-api.test.ts
import http from "node:http";
import crypto from "node:crypto";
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
  const { API_ENDPOINTS, API_KEY_PATTERN, API_RATE_LIMIT_PER_MINUTE, API_ORG_RATE_LIMIT_PER_MINUTE, API_FAILED_AUTH_PER_MINUTE } = await import("../../shared/apiAccess");
  const { buildCompetencyRegisterRows } = await import("../../server/competencyRegisterExcel");
  const { labMethodClocks } = await import("../../server/competencyReminders");
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { purgeRule, planCustomerPurge, applyCustomerPurge } = await import("../../server/customerPurge");
  const bcrypt = (await import("bcryptjs")).default;
  // The limits and the cache are minute windows on Date.now(); each section that counts starts a new minute by moving the clock
  // ahead, so no section depends on how fast the one before it ran.
  const realNow = Date.now.bind(Date);
  let shiftMs = 0;
  Date.now = () => realNow() + shiftMs;
  const nextMinute = () => { shiftMs += 61_000; };
  const sqlite = (db as any).$client;
  sqlite.pragma("foreign_keys = OFF");
  const cols = (t: string) => sqlite.prepare(`PRAGMA table_info(${t})`).all() as { name: string; notnull: number; dflt_value: any }[];
  const insert = (table: string, values: Record<string, unknown>) => {
    const row: Record<string, unknown> = { ...values };
    for (const c of cols(table)) if (c.notnull && c.dflt_value == null && !(c.name in row) && c.name !== "id") row[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /count|_id$|is_|mean|sd$|clia_allowable|value|size|number/i.test(c.name) ? 0 : "made-up";
    const keys = Object.keys(row);
    return Number(sqlite.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map((k) => "@" + k).join(",")})`).run(row).lastInsertRowid);
  };
  const PW = ["Made", "up", "Key", "19!"].join("-");
  const HASH = bcrypt.hashSync(PW, 4);
  // Every account carries a surname that must never come back in an API answer.
  const user = (tag: string, plan = "free") => insert("users", { email: `${tag}-b19@example.test`, name: `Pat Quillon${tag}`, plan, seat_count: 0, password_hash: HASH });
  const labOf = (name: string, owner: number, extra: Record<string, unknown> = {}) => insert("labs", { lab_name: name, owner_user_id: owner, plan: "hospital", time_zone: "America/New_York", ...extra });
  const member = (lab: number, u: number, role = "staff", extra: Record<string, unknown> = {}) => insert("lab_members", { lab_id: lab, user_id: u, role, status: "active", ...extra });
  const orgMember = (org: number, u: number, role: string) => insert("organization_members", { organization_id: org, user_id: u, org_role: role, status: "active" });

  // ── Three organizations, people and labs ──
  const OWNER = user("owner", "hospital"), OWNER2 = user("owner2", "hospital"), OWNER3 = user("owner3");
  const ORGADMIN = user("orgadmin"), LABADMIN = user("labadmin", "hospital"), STAFF = user("staff", "hospital"), SUPPORT = user("support", "enterprise");
  const ORG1 = insert("organizations", { name: "Made-up System One", billing_owner_user_id: OWNER, plan: "enterprise" });
  const ORG2 = insert("organizations", { name: "Made-up System Two", billing_owner_user_id: OWNER2, plan: "enterprise" });
  const ORG3 = insert("organizations", { name: "Made-up System Three", billing_owner_user_id: OWNER3, plan: null });
  orgMember(ORG1, OWNER, "org_owner"); orgMember(ORG1, ORGADMIN, "org_admin"); orgMember(ORG1, SUPPORT, "org_owner");
  orgMember(ORG2, OWNER2, "org_owner"); orgMember(ORG3, OWNER3, "org_owner");
  sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(SUPPORT);
  const X1 = labOf("Alder Lab", OWNER, { organization_id: ORG1, clia_number: "22D0000101", accreditation_cap: 1, accreditation_tjc: 1 });
  const X2 = labOf("Birch Lab", OWNER, { organization_id: ORG1, clia_number: "22D0000102" });
  const X3 = labOf("Cedar Lab", OWNER, { organization_id: ORG1, clia_number: "22D0000103", plan: null });
  const XT = labOf("Elm Trial Lab", OWNER, { organization_id: ORG1, is_trial: 1, subscription_expires_at: "2026-01-01T00:00:00Z" });
  const XR = labOf("Repository", OWNER, { organization_id: ORG1, is_repository: 1 });
  const XRET = labOf("Retired Lab", OWNER, { organization_id: ORG1, retired_at: "2026-06-01T00:00:00Z" });
  const Y1 = labOf("Fir Lab", OWNER2, { organization_id: ORG2, clia_number: "33D0000101" });
  const Z1 = labOf("Hazel Lab", OWNER3, { organization_id: ORG3, plan: null });
  const S1 = labOf("Solo Lab", OWNER, { clia_number: "44D0000101" });
  member(X1, OWNER, "owner"); member(Y1, OWNER2, "owner"); member(S1, OWNER, "owner"); member(Z1, OWNER3, "owner");
  member(X1, LABADMIN, "admin", { role_name: "Quality Manager" }); member(X1, STAFF);
  insert("user_seats", { owner_user_id: OWNER, seat_email: "staff-b19@example.test", seat_user_id: STAFF, invited_at: "2026-11-01T00:00:00Z", accepted_at: "2026-11-01T00:00:00Z", status: "active", permissions: '{"mode":"view_all"}', invite_token: "b19-staff-seat", lab_id: X1, seat_type: "staff_portal" });
  const NORTH = insert("rollup_groups", { name: "North", kind: "region", organization_id: ORG1, created_by_user_id: OWNER });
  insert("rollup_group_labs", { group_id: NORTH, lab_id: X1 });
  const PERSONAL = insert("rollup_groups", { name: "Personal Network", kind: "consultant", owner_user_id: OWNER, created_by_user_id: OWNER });
  insert("rollup_group_labs", { group_id: PERSONAL, lab_id: X1 });

  // ── What X1 holds (and one marker per other lab that must never show) ──
  const today = withLabClock("America/New_York", () => labToday());
  const day = (n: number) => addLabDays(today, n);
  const month = today.slice(0, 7);
  const prevMonth = addLabDays(`${month}-01`, -1).slice(0, 7);
  const map = (lab: number) => insert("veritamap_maps", { user_id: OWNER, lab_id: lab, name: "Made-up map" });
  const instrument = (m: number, name: string, nick: string) => insert("veritamap_instruments", { map_id: m, instrument_name: name, nickname: nick, role: "Primary", category: "Chemistry" });
  const test = (m: number, inst: number, analyte: string, extra: Record<string, unknown> = {}) => insert("veritamap_instrument_tests", { map_id: m, instrument_id: inst, analyte, specialty: "General Chemistry", complexity: "MODERATE", active: 1, ...extra });
  const study = (lab: number, name: string, inst: string, type: string, date: string, status = "pass", state = "finalized") => insert("studies", { user_id: OWNER, lab_id: lab, test_name: name, instrument: inst, study_type: type, status, lifecycle_state: state, date, finalized_at: date, data_points: "[]", instruments: "[]" });
  const m1 = map(X1), A = instrument(m1, "Alphamatic 500", "Ann"), B = instrument(m1, "Betatron 9", "Ben");
  test(m1, A, "Sodium"); test(m1, B, "Sodium"); test(m1, A, "Potassium"); test(m1, A, "Glucose");
  study(X1, "Sodium", "Alphamatic 500 Ann", "cal_ver", day(-250)); study(X1, "Potassium", "Alphamatic 500 Ann", "cal_ver", day(-20)); study(X1, "Glucose", "Alphamatic 500 Ann", "cal_ver", day(-10), "fail");
  const mY = map(Y1); test(mY, instrument(mY, "Foreign 9000", "Zed"), "Zebra Analyte");
  // Competency: two testing people on X1's roster (one with a signed method), one not testing, one inactive, one in Y1.
  const SL1 = insert("staff_labs", { user_id: OWNER, tier2_lab_id: X1, lab_name: "Alder Lab", clia_number: "22D0000101" });
  const SLY = insert("staff_labs", { user_id: OWNER2, tier2_lab_id: Y1, lab_name: "Fir Lab", clia_number: "33D0000101" });
  const emp = (sl: number, lab: number, first: string, last: string, extra: Record<string, unknown> = {}) => insert("staff_employees", { lab_id: sl, tier2_lab_id: lab, user_id: OWNER, first_name: first, last_name: last, title: "MLS", hire_date: "2020-01-15", highest_complexity: "H", performs_testing: 1, status: "active", created_at: "2020-01-15T00:00:00Z", updated_at: "2020-01-15T00:00:00Z", ...extra });
  const E1 = emp(SL1, X1, "Made-up", "Rowan"), E2 = emp(SL1, X1, "Made-up", "Sorrel");
  emp(SL1, X1, "Made-up", "NotTesting", { performs_testing: 0 }); emp(SL1, X1, "Made-up", "Inactive", { status: "inactive" });
  emp(SLY, Y1, "Zebra", "Foreigner");
  insert("staff_competency_schedules", { employee_id: E2, recorded_as: "existing", last_annual_completed_at: day(-400), annual_due_at: day(-35) });
  insert("staff_employee_instruments", { employee_id: E1, instrument_id: A, created_at: "2026-01-01T00:00:00Z" });
  insert("staff_employee_instruments", { employee_id: E1, instrument_id: B, created_at: "2026-01-01T00:00:00Z" });
  insert("competency_method_signoffs", { lab_id: X1, staff_employee_id: E1, instrument_id: A, milestone: "initial", signed_date: day(-100), signer_name: "Pat QuillonEvaluator", signer_role: "Technical consultant", determination: "pass", created_at: "2026-01-01T00:00:00Z" });
  // VeritaQC on X1: Glucose level 1 (4 runs this month, one voided; two rejected: one with an open corrective action, one with none;
  // a superseded rejection on a good run; a run last month); Sodium level 2 (one clean run). Y1 has its own lot.
  const lot = (lab: number, analyte: string, level: string, n: string) => insert("qc_control_lots", { lab_id: lab, analyte, level, lot_number: n, mfr_mean: 100, mfr_sd: 2 });
  const run = (lab: number, l: number, date: string, extra: Record<string, unknown> = {}) => insert("qc_results", { lab_id: lab, control_lot_id: l, result_value: 100, result_date: date, ...extra });
  const viol = (r: number, severity = "rejection", extra: Record<string, unknown> = {}) => insert("qc_rule_violations", { qc_result_id: r, rule_code: "1-3s", severity, ...extra });
  const ca = (lab: number, r: number, status: string) => insert("qc_corrective_actions", { lab_id: lab, qc_result_id: r, action_taken: "Made-up action", taken_by_user_id: OWNER, status });
  const G1 = lot(X1, "Glucose", "1", "G-1"), N2 = lot(X1, "Sodium", "2", "N-2"), YL = lot(Y1, "Zebra Analyte", "1", "Z-1");
  const r1 = run(X1, G1, today), r2 = run(X1, G1, today), r3 = run(X1, G1, today), r4 = run(X1, G1, today, { voided_at: "2026-11-30T00:00:00Z" });
  run(X1, G1, `${prevMonth}-15`); run(X1, N2, today); run(Y1, YL, today);
  viol(r1, "rejection", { superseded_at: "2026-11-30T00:00:00Z" }); viol(r2); viol(r3); viol(r4); viol(r1, "warning");
  ca(X1, r2, "open"); ca(X1, r1, "resolved");
  // VeritaResponse: an open CAP finding past due, assigned to the lab's admin (role name Quality Manager), with text that must
  // never be sent; a closed one; an open COLA finding past its soft target, unassigned; one in Y1.
  const finding = (lab: number, extra: Record<string, unknown>) => insert("findings", { user_id: OWNER, lab_id: lab, source_type: "inspection", description: "Pat Quillon described something", surveyor_notes: "Surveyor said Quillon", ...extra });
  const F1 = finding(X1, { accreditor: "CAP", status: "open", finding_number: "CAP-01", standard_ref: "GEN.20316", due_date: day(-3), assignee_user_id: LABADMIN, updated_at: "2026-11-20 10:00:00" });
  const F2 = finding(X1, { accreditor: "TJC", status: "closed", finding_number: "TJC-02", standard_ref: "QSA.02.03.01", due_date: day(-40), updated_at: "2026-10-01 10:00:00" });
  const F3 = finding(X1, { accreditor: "COLA", status: "open", finding_number: "COLA-03", standard_ref: "QC 15", due_date: day(-2), updated_at: "2026-11-25T12:00:00.000Z" });
  finding(Y1, { accreditor: "CAP", status: "open", finding_number: "ZEBRA-9", standard_ref: "Zebra", due_date: day(5) });
  // VeritaDC: an approved document at version 2.1; a document whose revision is a draft with 1.0 approved; a draft with nothing
  // approved; an archived one; one in Y1.
  const manual = insert("policy_manuals", { lab_id: X1, name: "Chemistry" });
  const doc = (lab: number, extra: Record<string, unknown>) => insert("policy_documents", { lab_id: lab, owner_user_id: OWNER, review_interval_months: 24, created_at: "2026-01-01 00:00:00", ...extra });
  const ver = (d: number, major: number, minor: number) => insert("policy_versions", { document_id: d, version_number: major * 10 + minor, version_major: major, version_minor: minor, file_path: "x", file_format: "pdf", file_size_bytes: 1, file_hash_sha256: "0".repeat(64), uploaded_by: OWNER });
  const D1 = doc(X1, { title: "Glucose procedure", doc_number: "CHEM-001", manual_id: manual, status: "approved", effective_date: "2026-02-01", next_review_date: day(-5), updated_at: "2026-11-20 09:00:00" });
  const v21 = ver(D1, 2, 1); sqlite.prepare("UPDATE policy_documents SET current_version_id = ?, approved_version_id = ? WHERE id = ?").run(v21, v21, D1);
  const D2 = doc(X1, { title: "Sodium procedure", doc_number: "CHEM-002", manual_id: manual, status: "draft", next_review_date: day(200), updated_at: "2026-10-01 09:00:00" });
  const v10 = ver(D2, 1, 0), v11 = ver(D2, 1, 1); sqlite.prepare("UPDATE policy_documents SET current_version_id = ?, approved_version_id = ? WHERE id = ?").run(v11, v10, D2);
  const D3 = doc(X1, { title: "New draft", status: "draft", updated_at: "2026-10-01 09:00:00" });
  doc(X1, { title: "Archived thing", status: "approved", archived_at: "2026-05-01T00:00:00Z" });
  doc(Y1, { title: "Zebra manual", status: "approved" });

  const app = express();
  app.use(express.json());
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const jwt = (await import("jsonwebtoken")).default;
  const tok = (uid: number, extra: Record<string, unknown> = {}) => jwt.sign({ svc: true, userId: uid, ...extra }, process.env.JWT_SECRET!, { expiresIn: "10m" });
  const parse = async (r: Response) => { const text = await r.text(); let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ } return { s: r.status, j, text, h: r.headers }; };
  const session = async (method: string, path: string, uid: number | null, body?: unknown) =>
    parse(await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(uid ? { Authorization: `Bearer ${tok(uid)}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const v1 = async (path: string, key: string | null, opts: { method?: string; ip?: string; headers?: Record<string, string> } = {}) =>
    parse(await fetch(base + path, { method: opts.method || "GET", headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(opts.ip ? { "X-Forwarded-For": opts.ip } : {}), ...(opts.headers || {}) } }));
  const show = (r: { s: number; text: string }) => `${r.s} ${r.text.slice(0, 220)}`;
  const ids = (...n: number[]) => JSON.stringify([...n].sort((a, b) => a - b));
  const NAMES = /Quillon/;
  const FOREIGN = /Zebra|Fir Lab|33D0000101|Hazel|Solo Lab|Elm Trial|Retired Lab|Repository/;
  const DASH = new RegExp("[\\u2013\\u2014]");
  const count = (t: string) => Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n);
  const make = (uid: number, org: number, body: Record<string, unknown>) => session("POST", `/api/organizations/${org}/api-keys`, uid, { typedName: "Pat Quillon", password: PW, ...body });
  const revoke = (uid: number, org: number, id: number, body: Record<string, unknown> = { typedName: "Pat Quillon", password: PW }) => session("POST", `/api/organizations/${org}/api-keys/${id}/revoke`, uid, body);
  const snapshot = () => JSON.stringify(["findings", "policy_documents", "policy_versions", "qc_results", "qc_corrective_actions", "staff_employees", "studies", "labs", "organizations", "organization_members", "api_keys", "api_key_labs", "audit_log"]
    .map((t) => sqlite.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(id), 0) AS s FROM ${t}`).get()));

  try {
    // ── 0. Before ──
    const before = await session("GET", `/api/labs/${X1}/readiness`, OWNER);
    const none = await v1("/api/v1/labs", null);
    check("0. before: a system outside reads a lab only through a person's sign-in session (it works on /api/labs/:id/readiness); no key exists and /api/v1 asks for one",
      before.s === 200 && count("api_keys") === 0 && none.s === 401 && none.j.code === "API_KEY_REQUIRED", `${show(before)} | ${show(none)}`);

    // ── 1. Keys ──
    const list0 = await session("GET", "/api/api-keys", OWNER);
    const org1 = (list0.j.organizations || []).find((o: any) => o.id === ORG1);
    check("1a. the owner's API access list: their organization, the labs a key can reach (the organization's plan covers a lab with none of its own; not a trial that ended, a repository or retired), no keys yet",
      list0.s === 200 && list0.j.organizations.length === 1 && ids(...org1.labs.map((l: any) => l.id)) === ids(X1, X2, X3) && org1.keys.length === 0, show(list0));
    const noPw = await make(OWNER, ORG1, { name: "Data warehouse", password: undefined });
    const failsBefore = Number((sqlite.prepare("SELECT failed_login_count AS n FROM users WHERE id = ?").get(OWNER) as any)?.n || 0);
    const wrongPw = await make(OWNER, ORG1, { name: "Data warehouse", password: "not-the-password" });
    const failsAfter = Number((sqlite.prepare("SELECT failed_login_count AS n FROM users WHERE id = ?").get(OWNER) as any)?.n || 0);
    const noName = await make(OWNER, ORG1, { name: "Data warehouse", typedName: "" });
    check("1b. making a key needs the owner's name and password again: none 400, a wrong one 401 (counted toward the lockout), and nothing is stored",
      noPw.s === 400 && wrongPw.s === 401 && wrongPw.j.error === "Password incorrect; no key was made." && noName.s === 400 && failsAfter === failsBefore + 1 && count("api_keys") === 0,
      `${show(noPw)} | ${show(wrongPw)} | ${show(noName)} | fails ${failsBefore}->${failsAfter}`);
    const made = await make(OWNER, ORG1, { name: "Data warehouse" });
    const K1: string = made.j.key;
    const k1Row = sqlite.prepare("SELECT * FROM api_keys WHERE id = ?").get(made.j.api_key?.id) as any;
    check("1c. made (201): shown once as vla_ and 43 random characters, marked shown_once, no-store", made.s === 201 && API_KEY_PATTERN.test(K1 || "") && made.j.shown_once === true && made.h.get("cache-control") === "no-store", show(made));
    const dbText = JSON.stringify(sqlite.prepare("SELECT * FROM api_keys").all()) + JSON.stringify(sqlite.prepare("SELECT * FROM audit_log").all());
    check("1d. stored only as its SHA-256 and a 12-character prefix: the key itself is nowhere in the database",
      k1Row?.key_hash === crypto.createHash("sha256").update(K1).digest("hex") && k1Row?.key_prefix === K1.slice(0, 12) && !dbText.includes(K1) && !dbText.includes(K1.slice(12)),
      JSON.stringify({ hash: k1Row?.key_hash, prefix: k1Row?.key_prefix }));
    const days = (Date.parse(k1Row.expires_at) - Date.parse(k1Row.created_at)) / 86400000;
    check("1e. it reaches all the organization's labs, expires in one year by default, and records the password signature", k1Row.lab_scope === "all" && Math.round(days) === 365 && k1Row.created_signed_with === "password", JSON.stringify(k1Row));
    const tooLong = await make(OWNER, ORG1, { name: "Too long", expiresInDays: 731 });
    const twoYears = await make(OWNER, ORG1, { name: "Two years", expiresInDays: 730 });
    check("1f. two years at most: 731 days refused (400), 730 made", tooLong.s === 400 && tooLong.j.code === "EXPIRY_INVALID" && twoYears.s === 201, `${show(tooLong)} | ${show(twoYears)}`);
    const chosen = await make(OWNER, ORG1, { name: "HR system", labScope: "chosen", labIds: [X1] });
    const K2: string = chosen.j.key;
    const foreign = await make(OWNER, ORG1, { name: "Bad", labScope: "chosen", labIds: [X1, Y1] });
    const trial = await make(OWNER, ORG1, { name: "Bad", labScope: "chosen", labIds: [XT] });
    const emptyChoice = await make(OWNER, ORG1, { name: "Bad", labScope: "chosen", labIds: [] });
    const phi = await make(OWNER, ORG1, { name: "MRN 12345678 export" });
    check("1g. chosen labs only from the organization's reachable labs: another organization's (400 LAB_NOT_IN_ORGANIZATION), a trial that ended (400), none (400); a name like patient information 400",
      chosen.s === 201 && foreign.s === 400 && foreign.j.code === "LAB_NOT_IN_ORGANIZATION" && trial.s === 400 && emptyChoice.s === 400 && phi.s === 400 && phi.j.code === "PHI_REFUSED",
      [chosen, foreign, trial, emptyChoice, phi].map(show).join(" | "));
    const keysBefore = count("api_keys");
    const refusals = {
      orgAdmin: await make(ORGADMIN, ORG1, { name: "X" }), orgAdminList: await session("GET", "/api/api-keys", ORGADMIN),
      labAdmin: await make(LABADMIN, ORG1, { name: "X" }), staff: await make(STAFF, ORG1, { name: "X" }), staffList: await session("GET", "/api/api-keys", STAFF),
      support: await make(SUPPORT, ORG1, { name: "X" }), supportList: await session("GET", "/api/api-keys", SUPPORT),
      otherOwner: await make(OWNER2, ORG1, { name: "X" }), signedOut: await session("POST", `/api/organizations/${ORG1}/api-keys`, null, { name: "X" }),
      demo: parse(await fetch(`${base}/api/organizations/${ORG1}/api-keys`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt.sign({ userId: OWNER, isDemo: true }, process.env.JWT_SECRET!)}` }, body: JSON.stringify({ name: "X", typedName: "Pat Quillon", password: PW }) })),
      noPlan: await make(OWNER3, ORG3, { name: "X" }),
    };
    const demo = await refusals.demo;
    check("1h. refused, and nothing stored: an org admin (403 ORG_OWNER_ONLY), a lab's own admin (403), a Staff login (403), Veritas support even holding org_owner (403 VLS_SUPPORT_CANNOT_MANAGE_KEYS), another organization's owner (404), signed out (401), the demo (403), an organization with no plan (403 PLAN_REQUIRED)",
      refusals.orgAdmin.s === 403 && refusals.orgAdmin.j.code === "ORG_OWNER_ONLY" && refusals.orgAdminList.s === 403 && refusals.labAdmin.s === 403 && refusals.staff.s === 403 && refusals.staffList.s === 403
        && refusals.support.s === 403 && refusals.support.j.code === "VLS_SUPPORT_CANNOT_MANAGE_KEYS" && refusals.supportList.s === 403
        && refusals.otherOwner.s === 404 && refusals.signedOut.s === 401 && demo.s === 403 && refusals.noPlan.s === 403 && refusals.noPlan.j.code === "PLAN_REQUIRED" && count("api_keys") === keysBefore,
      Object.entries(refusals).filter(([k]) => k !== "demo").map(([k, r]: any) => `${k} ${r.s} ${r.j?.code}`).join(", ") + ` demo ${demo.s}`);
    const list1 = await session("GET", "/api/api-keys", OWNER);
    const keys1 = (list1.j.organizations?.[0]?.keys || []) as any[];
    const hr = keys1.find((k) => k.name === "HR system");
    check("1i. the list shows each key's name, first characters, reach, who made it and when, expiry, last used and status; never the key or its hash",
      list1.s === 200 && keys1.length === 3 && hr?.lab_scope === "chosen" && JSON.stringify(hr.labs) === JSON.stringify([{ id: X1, name: "Alder Lab" }]) && hr.created_by === "Pat Quillonowner"
        && hr.status === "active" && hr.last_used_at === null && hr.shown === K2.slice(0, 12) && !list1.text.includes(K1) && !list1.text.includes(K2) && !list1.text.includes(k1Row.key_hash),
      show(list1));
    const audits = sqlite.prepare("SELECT user_id, action, entity_id, after_json FROM audit_log WHERE entity_type = 'api_key' ORDER BY id").all() as any[];
    check("1j. each key made wrote an audit row: who, the key's id, name, reach and expiry, never the key or hash",
      audits.length === 3 && audits.every((a) => a.user_id === OWNER && a.action === "create") && audits[0].entity_id === String(k1Row.id)
        && !JSON.stringify(audits).includes(K1) && !JSON.stringify(audits).includes(k1Row.key_hash) && JSON.parse(audits[2].after_json).lab_ids[0] === X1,
      JSON.stringify(audits));

    // ── 2. Every endpoint's shape ──
    nextMinute();
    const snap0 = snapshot();
    const labs = await v1("/api/v1/labs", K1);
    const x1 = (labs.j.data || []).find((l: any) => l.id === X1);
    check("2a. /api/v1/labs: exactly the organization's reachable labs, with CLIA, accreditors, organization, its groups (never a person's own), time zone; paged",
      labs.s === 200 && ids(...labs.j.data.map((l: any) => l.id)) === ids(X1, X2, X3) && x1.clia_number === "22D0000101" && JSON.stringify(x1.accreditors) === '["CAP","TJC"]'
        && x1.organization.id === ORG1 && JSON.stringify(x1.groups) === JSON.stringify([{ id: NORTH, name: "North", kind: "region" }]) && x1.time_zone === "America/New_York"
        && labs.j.page === 1 && labs.j.total === 3 && labs.j.next_page === null && labs.h.get("cache-control") === "no-store",
      show(labs));
    const ready = await v1(`/api/v1/labs/${X1}/readiness`, K1);
    const screen = await session("GET", `/api/labs/${X1}/readiness`, OWNER);
    check("2b. readiness: the Inspection Readiness route's own modules and overall for the lab",
      ready.s === 200 && ready.j.lab.id === X1 && ready.j.as_of === today && JSON.stringify(ready.j.modules) === JSON.stringify(screen.j.modules) && JSON.stringify(ready.j.overall) === JSON.stringify(screen.j.overall),
      `${show(ready)} | ${show(screen)}`);
    const comp = await v1(`/api/v1/labs/${X1}/competency`, K1);
    const reg = withLabClock("America/New_York", () => {
      const employees = sqlite.prepare(`SELECT e.*, s.recorded_as, s.initial_completed_at, s.six_month_due_at, s.six_month_completed_at, s.first_annual_due_at, s.first_annual_completed_at, s.annual_due_at, s.last_annual_completed_at
        FROM staff_employees e LEFT JOIN staff_competency_schedules s ON s.employee_id = e.id WHERE e.tier2_lab_id = ? AND e.status = 'active' AND e.performs_testing = 1`).all(X1);
      return buildCompetencyRegisterRows({ employees, testSystems: new Map(), events: [], nys: false, methods: labMethodClocks(sqlite, X1) }, new Date(labToday() + "T00:00:00Z"));
    });
    const rowan = (comp.j.data || []).find((p: any) => p.roster_id === E1), sorrel = (comp.j.data || []).find((p: any) => p.roster_id === E2);
    const regRowan = reg.personnel.find((p: any) => p.name === "Rowan, Made-up"), regSorrel = reg.personnel.find((p: any) => p.name === "Sorrel, Made-up");
    const regMethodA = reg.byMethod.find((m: any) => m.name === "Rowan, Made-up" && m.method.startsWith("Alphamatic"));
    const apiMethodA = rowan?.methods?.find((m: any) => m.method_id === A);
    check("2c. competency: the active testing people on the lab's roster only, each with the register's status and next due, and each method's status, last sign-off and next due as the register's By Method sheet",
      comp.s === 200 && ids(...comp.j.data.map((p: any) => p.roster_id)) === ids(E1, E2) && rowan.title === "MLS" && rowan.status_label === regRowan.status && rowan.next_due === regRowan.nextDue
        && sorrel.status_label === regSorrel.status && sorrel.status === "overdue" && rowan.methods.length === 2 && apiMethodA.status_label === regMethodA.status
        && apiMethodA.next_due === regMethodA.nextDue && apiMethodA.late_ceiling === regMethodA.lateCeiling && apiMethodA.last_signoff.milestone === "initial" && apiMethodA.last_signoff.date === day(-100)
        && rowan.methods.find((m: any) => m.method_id === B).status === "initial_not_signed" && !NAMES.test(comp.text),
      `${show(comp)} | register ${JSON.stringify(regRowan)} ${JSON.stringify(regMethodA)}`);
    const cov = await v1(`/api/v1/labs/${X1}/verification-coverage`, K1);
    const gapsScreen = await session("GET", `/api/readiness/rollup/verification-gaps?labId=${X1}`, OWNER);
    const key = (r: any) => `${r.requirement}|${r.analyzer}|${r.test}|${r.status}|${r.due_on}`;
    check("2d. verification coverage: exactly the cross-lab missing-studies list's rows for the lab (its Coverage page), with totals",
      cov.s === 200 && cov.j.has_map === true && cov.j.data.length > 0 && JSON.stringify(cov.j.data.map(key).sort()) === JSON.stringify(gapsScreen.j.rows.map(key).sort())
        && cov.j.totals.missing === gapsScreen.j.totals.missing && cov.j.totals.overdue === gapsScreen.j.totals.overdue && cov.j.totals.review === gapsScreen.j.totals.review,
      `${show(cov)} | ${show(gapsScreen)}`);
    const qc = await v1(`/api/v1/labs/${X1}/qc-summary?month=${month}`, K1);
    const qcDefault = await v1(`/api/v1/labs/${X1}/qc-summary`, K1);
    const qcPrev = await v1(`/api/v1/labs/${X1}/qc-summary?month=${prevMonth}`, K1);
    const glu = (qc.j.data || []).find((r: any) => r.test === "Glucose");
    check("2e. QC summary by test and level: voided runs and superseded rules left out (Glucose L1: 3 runs, 2 rejected, 1 open corrective action, 1 rejection with none); the month defaults to the lab's own",
      qc.s === 200 && qc.j.month === month && qc.j.data.length === 2 && glu.level === "1" && glu.lots === 1 && glu.runs === 3 && glu.rejected_runs === 2 && glu.open_corrective_actions === 1
        && glu.rejections_without_corrective_action === 1 && qcDefault.j.month === month && JSON.stringify(qcDefault.j.data) === JSON.stringify(qc.j.data)
        && qcPrev.j.data.length === 1 && qcPrev.j.data[0].runs === 1 && !FOREIGN.test(qc.text),
      `${show(qc)} | ${show(qcPrev)}`);
    const fnd = await v1(`/api/v1/labs/${X1}/findings`, K1);
    const fOpen = await v1(`/api/v1/labs/${X1}/findings?status=open`, K1);
    const fSince = await v1(`/api/v1/labs/${X1}/findings?updated_since=2026-11-21`, K1);
    const f1 = (fnd.j.data || []).find((f: any) => f.id === F1), f3 = (fnd.j.data || []).find((f: any) => f.id === F3);
    check("2f. findings: status, standard, due date, past due by the list's rule (CAP yes, COLA a soft target no), the owner's role in the lab and no description, notes or names; status=open and updated_since",
      fnd.s === 200 && ids(...fnd.j.data.map((f: any) => f.id)) === ids(F1, F2, F3) && f1.standard === "GEN.20316" && f1.past_due === true && f1.owner_role === "Quality Manager"
        && f1.entry_type === "inspection" && f3.past_due === false && f3.owner_role === null && f3.updated_at === "2026-11-25T12:00:00.000Z" && !NAMES.test(fnd.text) && !/described|Surveyor said/.test(fnd.text)
        && ids(...fOpen.j.data.map((f: any) => f.id)) === ids(F1, F3) && ids(...fSince.j.data.map((f: any) => f.id)) === ids(F3),
      `${show(fnd)} | open ${show(fOpen)} | since ${show(fSince)}`);
    const docs = await v1(`/api/v1/labs/${X1}/documents`, K1);
    const dSince = await v1(`/api/v1/labs/${X1}/documents?updated_since=2026-11-01T00:00:00Z`, K1);
    const d1 = (docs.j.data || []).find((d: any) => d.id === D1), d2 = (docs.j.data || []).find((d: any) => d.id === D2), d3 = (docs.j.data || []).find((d: any) => d.id === D3);
    check("2g. documents: number, title, manual, status, the approved version (2.1; 1.0 while its revision is a draft; none for a new draft), review date and overdue; archived left out; updated_since",
      docs.s === 200 && docs.j.data.length === 3 && d1.doc_number === "CHEM-001" && d1.manual === "Chemistry" && d1.approved_version === "2.1" && d1.review_overdue === true && d1.next_review_date === day(-5)
        && d2.status === "draft" && d2.approved_version === "1.0" && d2.review_overdue === false && d3.approved_version === null && ids(...dSince.j.data.map((d: any) => d.id)) === ids(D1),
      `${show(docs)} | since ${show(dSince)}`);
    const missing: string[] = [];
    for (const e of API_ENDPOINTS) {
      const r = await v1(e.path.replace("{id}", String(X1)), K1);
      const row = e.rowsAt === "data" ? r.j.data?.[0] : r.j;
      if (r.s !== 200 || !row) { missing.push(`${e.path} ${r.s}`); continue; }
      for (const f of e.fields) if (!(f.name in row)) missing.push(`${e.path} ${f.name}`);
      if (DASH.test(JSON.stringify(e))) missing.push(`${e.path} has a dash`);
    }
    check(`2h. every documented field of all ${API_ENDPOINTS.length} endpoints is in its live answer (the documentation can't drift)`, API_ENDPOINTS.length === 7 && missing.length === 0, missing.join(", "));
    const p2 = await v1("/api/v1/labs?per_page=1&page=2", K1);
    const bad = await Promise.all([
      v1("/api/v1/labs?per_page=501", K1), v1("/api/v1/labs?page=0", K1), v1(`/api/v1/labs/${X1}/qc-summary?month=2026-13`, K1),
      v1(`/api/v1/labs/${X1}/findings?updated_since=yesterday`, K1), v1(`/api/v1/labs/${X1}/findings?status=closed`, K1),
    ]);
    check("2i. paging (per_page=1, page=2 gives the second lab and page 3 next) and bad parameters answer 400 BAD_PARAMETER",
      p2.s === 200 && p2.j.data.length === 1 && p2.j.data[0].id === X2 && p2.j.next_page === 3 && p2.j.total === 3 && bad.every((r) => r.s === 400 && r.j.code === "BAD_PARAMETER"),
      `${show(p2)} | ${bad.map(show).join(" | ")}`);
    const snap1 = snapshot();

    // ── 3. Reach ──
    nextMinute();
    const out = await Promise.all([Y1, XT, XR, XRET, S1, Z1, 999999].map((id) => v1(`/api/v1/labs/${id}/findings`, K1)));
    const odd = await Promise.all(["abc", "-1", `${X1}x`].map((id) => v1(`/api/v1/labs/${id}/readiness`, K1)));
    check("3a. a lab the key doesn't reach answers 404 LAB_NOT_FOUND, the same as one that doesn't exist: another organization's, a trial that ended, a repository, retired, standalone, off-plan, unknown, malformed",
      [...out, ...odd].every((r) => r.s === 404 && r.j.code === "LAB_NOT_FOUND" && !FOREIGN.test(r.text)), [...out, ...odd].map(show).join(" | "));
    const k2Labs = await v1("/api/v1/labs", K2), k2X2 = await v1(`/api/v1/labs/${X2}/documents`, K2), k2X1 = await v1(`/api/v1/labs/${X1}/documents`, K2);
    check("3b. a chosen-labs key reads its own lab and answers 404 for the organization's other labs", ids(...k2Labs.j.data.map((l: any) => l.id)) === ids(X1) && k2X1.s === 200 && k2X2.s === 404, `${show(k2Labs)} | ${show(k2X2)}`);
    sqlite.prepare("UPDATE labs SET organization_id = NULL WHERE id = ?").run(X2);
    const left = await v1(`/api/v1/labs/${X2}/readiness`, K1), leftList = await v1("/api/v1/labs", K1);
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id = ?").run(ORG1, X2);
    check("3c. a lab that leaves the organization drops out of every key at once (404, gone from the list)", left.s === 404 && ids(...leftList.j.data.map((l: any) => l.id)) === ids(X1, X3), `${show(left)} | ${show(leftList)}`);
    const made2 = await make(OWNER2, ORG2, { name: "Other system" });
    const KY: string = made2.j.key;
    const ky = await v1("/api/v1/labs", KY), kyX1 = await v1(`/api/v1/labs/${X1}/competency`, KY);
    check("3d. another organization's key reads only its own lab, and X1 is 404 to it", made2.s === 201 && ids(...ky.j.data.map((l: any) => l.id)) === ids(Y1) && kyX1.s === 404, `${show(ky)} | ${show(kyX1)}`);

    // ── 4. Who ──
    nextMinute();
    const viaSession = await v1("/api/v1/labs", tok(OWNER), { ip: "198.51.100.4" });
    const viaGarbage = await v1("/api/v1/labs", "garbage", { ip: "198.51.100.4" });
    const viaUnknown = await v1("/api/v1/labs", `vla_${"A".repeat(43)}`, { ip: "198.51.100.4" });
    const viaQuery = await v1(`/api/v1/labs?key=${K1}&api_key=${K1}`, null);
    const viaBasic = await v1("/api/v1/labs", null, { headers: { Authorization: `Basic ${Buffer.from(`${K1}:`).toString("base64")}` } });
    check("4a. /api/v1 takes only an API key in the Authorization header: a sign-in session (401 API_KEY_REQUIRED), something else (401), an unknown key (401 API_KEY_INVALID), a key in the query or as Basic (401)",
      viaSession.s === 401 && viaSession.j.code === "API_KEY_REQUIRED" && viaGarbage.s === 401 && viaUnknown.s === 401 && viaUnknown.j.code === "API_KEY_INVALID"
        && viaQuery.s === 401 && viaBasic.s === 401, [viaSession, viaGarbage, viaUnknown, viaQuery, viaBasic].map(show).join(" | "));
    const keysBefore4 = count("api_keys");
    const elsewhere = await Promise.all([
      ["GET", "/api/auth/me"], ["GET", `/api/labs/${X1}/readiness`], ["GET", "/api/readiness/rollup"], ["GET", "/api/readiness/rollup/findings"],
      ["GET", "/api/api-keys"], ["POST", `/api/organizations/${ORG1}/api-keys`], ["GET", `/api/labs/${X1}/veritapolicy/documents`], ["GET", "/api/findings"],
      ["GET", `/api/labs/${X1}/staff/competency-register.xlsx`], ["GET", "/api/staff-portal-session/policies"],
    ].map(([m, p]) => v1(p, K1, { method: m })));
    check("4b. a key works nowhere but /api/v1: sign-in routes, lab routes, the roll-up, key management, the register download and the staff login all answer 401",
      elsewhere.every((r) => r.s === 401) && count("api_keys") === keysBefore4, elsewhere.map((r) => r.s).join(","));
    const writes: any[] = [];
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const p of ["/api/v1/labs", `/api/v1/labs/${X1}/findings`, `/api/v1/labs/${X1}/documents`, "/api/v1"]) {
        writes.push(await v1(p, K1, { method }));
        writes.push(await v1(p, null, { method }));
      }
    }
    check("4c. any method but GET answers 405 READ_ONLY (Allow: GET, HEAD), with or without a key", writes.every((r) => r.s === 405 && r.j.code === "READ_ONLY" && r.h.get("allow") === "GET, HEAD"), writes.filter((r) => r.s !== 405).map(show).join(" | "));
    const unknown = await v1("/api/v1/labs/1/patients", K1), root = await v1("/api/v1", K1), head = await v1("/api/v1/labs", K1, { method: "HEAD" });
    check("4d. a path that isn't an endpoint answers 404 JSON, never the app's page; HEAD reads as GET", unknown.s === 404 && unknown.j.code === "NOT_FOUND" && root.s === 404 && head.s === 200, `${show(unknown)} | ${show(root)} | ${head.s}`);

    // ── 5. Revoke and expiry ──
    nextMinute();
    const twoId = Number(twoYears.j.api_key.id), K3: string = twoYears.j.key;
    const rvNoPw = await revoke(OWNER, ORG1, twoId, { typedName: "Pat Quillon" });
    const rvWrong = await revoke(OWNER, ORG1, twoId, { typedName: "Pat Quillon", password: "nope" });
    const rvOrgAdmin = await revoke(ORGADMIN, ORG1, twoId), rvSupport = await revoke(SUPPORT, ORG1, twoId), rvOther = await revoke(OWNER2, ORG1, twoId), rvCross = await revoke(OWNER2, ORG2, twoId);
    const stillWorks = await v1("/api/v1/labs", K3);
    check("5a. revoking asks the password again (none 400, wrong 401); an org admin (403), Veritas support (403) and another organization's owner (404, through either organization) can't; the key still works",
      rvNoPw.s === 400 && rvWrong.s === 401 && rvOrgAdmin.s === 403 && rvSupport.s === 403 && rvOther.s === 404 && rvCross.s === 404 && stillWorks.s === 200,
      [rvNoPw, rvWrong, rvOrgAdmin, rvSupport, rvOther, rvCross, stillWorks].map(show).join(" | "));
    const rv = await revoke(OWNER, ORG1, twoId);
    const afterRv = await v1("/api/v1/labs", K3), again = await revoke(OWNER, ORG1, twoId);
    const rvAudit = sqlite.prepare("SELECT user_id, action, before_json, after_json FROM audit_log WHERE entity_type = 'api_key' AND entity_id = ? ORDER BY id DESC LIMIT 1").get(String(twoId)) as any;
    check("5b. revoked (200, status revoked, by whom): the key answers 401 API_KEY_REVOKED at once; revoking again 409; the audit row records before and after",
      rv.s === 200 && rv.j.api_key.status === "revoked" && rv.j.api_key.revoked_by === "Pat Quillonowner" && afterRv.s === 401 && afterRv.j.code === "API_KEY_REVOKED" && again.s === 409
        && rvAudit?.action === "update" && JSON.parse(rvAudit.after_json).status === "revoked" && JSON.parse(rvAudit.before_json).status === "active",
      `${show(rv)} | ${show(afterRv)} | ${show(again)}`);
    sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", chosen.j.api_key.id);
    const expired = await v1("/api/v1/labs", K2);
    sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run(new Date(Date.now() + 86400000).toISOString(), chosen.j.api_key.id);
    check("5c. an expired key answers 401 API_KEY_EXPIRED", expired.s === 401 && expired.j.code === "API_KEY_EXPIRED", show(expired));
    sqlite.prepare("UPDATE organization_members SET status = 'inactive' WHERE organization_id = ? AND user_id = ?").run(ORG1, OWNER);
    const makerGone = await v1(`/api/v1/labs/${X1}/readiness`, K1), makerList = await session("GET", "/api/api-keys", OWNER);
    sqlite.prepare("UPDATE organization_members SET status = 'active' WHERE organization_id = ? AND user_id = ?").run(ORG1, OWNER);
    const OWNER4 = user("owner4", "hospital");
    const ORG4 = insert("organizations", { name: "Made-up Short-lived System", billing_owner_user_id: OWNER4, plan: "enterprise" });
    orgMember(ORG4, OWNER4, "org_owner");
    labOf("Gone Lab", OWNER4, { organization_id: ORG4 });
    const made4 = await make(OWNER4, ORG4, { name: "Short-lived" });
    const k4ok = await v1("/api/v1/labs", made4.j.key);
    sqlite.prepare("DELETE FROM organizations WHERE id = ?").run(ORG4);
    const k4gone = await v1("/api/v1/labs", made4.j.key);
    check("5d. decision: a key belongs to its organization, so it keeps working when its maker stops being an owner (they lose the list: 403); once the organization is gone it answers 401",
      makerGone.s === 200 && makerList.s === 403 && k4ok.s === 200 && k4gone.s === 401 && k4gone.j.code === "API_KEY_INVALID", `${show(makerGone)} | ${show(makerList)} | ${show(k4ok)} | ${show(k4gone)}`);

    // ── 6. Rate limit ──
    nextMinute();
    const fresh = await make(OWNER, ORG1, { name: "Busy system" });
    const KR: string = fresh.j.key;
    let firstRefused = 0;
    for (let i = 1; i <= API_RATE_LIMIT_PER_MINUTE; i++) { const r = await v1("/api/v1/labs", KR); if (r.s !== 200 && !firstRefused) firstRefused = i; }
    const over = await v1("/api/v1/labs", KR), other = await v1("/api/v1/labs", K1);
    let more429 = 0;
    for (let i = 0; i < 40; i++) if ((await v1("/api/v1/labs", KR)).s === 429) more429++;
    const retry = Number(over.h.get("retry-after"));
    const logged429 = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_key_uses WHERE api_key_id = ? AND status = 429").get(fresh.j.api_key.id) as any).n);
    check(`6a. ${API_RATE_LIMIT_PER_MINUTE} requests in a minute pass; the next answers 429 RATE_LIMITED with Retry-After (1 to 60 seconds); 41 refusals write one row on the use log; another key is unaffected`,
      firstRefused === 0 && over.s === 429 && over.j.code === "RATE_LIMITED" && retry >= 1 && retry <= 60 && more429 === 40 && logged429 === 1 && other.s === 200, `${firstRefused} ${show(over)} retry=${retry} more=${more429} logged=${logged429} other=${other.s}`);

    // ── 7. Audit ──
    const k1Id = Number(k1Row.id);
    const uses = sqlite.prepare("SELECT lab_id, method, route, status, used_at, ip_address FROM api_key_uses WHERE api_key_id = ? ORDER BY id").all(k1Id) as any[];
    const k1After = sqlite.prepare("SELECT last_used_at FROM api_keys WHERE id = ?").get(k1Id) as any;
    const readinessUse = uses.find((u) => u.route === "/api/v1/labs/:id/readiness" && u.status === 200 && u.lab_id === X1);
    const refusedUse = uses.find((u) => u.route === "/api/v1/labs/:id/findings" && u.status === 404 && u.lab_id === null);
    check("7a. every request a key made is on its use log (route, lab, answer, time, address), refusals too; last_used_at is set; a 405 and a call elsewhere are not a use",
      !!readinessUse && !!refusedUse && uses.every((u) => u.used_at && u.method && u.route.startsWith("/api/v1")) && !uses.some((u) => u.status === 405)
        && !!k1After?.last_used_at && realNow() - Date.parse(k1After.last_used_at) < 120000,
      JSON.stringify(uses.slice(0, 5)));
    const list2 = await session("GET", "/api/api-keys", OWNER);
    const k1Listed = list2.j.organizations[0].keys.find((k: any) => k.id === k1Id);
    check("7b. the API access list shows when each key was last used", !!k1Listed?.last_used_at, show(list2));

    // ── 8. Nothing else changed, nothing leaked ──
    const allAnswers = [labs, ready, comp, cov, qc, fnd, docs, p2, k2Labs, k2X1].map((r) => r.text).join("\n");
    check("8a. reads changed nothing but the use log: records, labs, organizations, keys and audit rows the same before and after section 2's reads", snap0 === snap1, `${snap0} | ${snap1}`);
    check("8b. no answer carries another organization's records, a lab outside the key, or any account's name (only the roster's own names)", !FOREIGN.test(allAnswers) && !NAMES.test(allAnswers), (allAnswers.match(FOREIGN) || allAnswers.match(NAMES) || [""])[0]);

    // ── 10. The security review's three fixes ──
    // 10a, 10b. A key that can't be used (revoked, expired, orphaned) is counted against its address like a wrong key, and writes at
    // most one row a minute on its use log.
    nextMinute();
    const rowsOfKey = (id: number) => Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_key_uses WHERE api_key_id = ?").get(id) as any).n);
    const burst = async (key: string, ip: string, n: number) => {
      const st: Record<number, number> = {};
      let first429 = 0;
      for (let i = 1; i <= n; i++) { const r = await v1("/api/v1/labs", key, { ip }); st[r.s] = (st[r.s] || 0) + 1; if (r.s === 429 && !first429) first429 = i; }
      return { st, first429 };
    };
    const rv0 = rowsOfKey(twoId);
    const rvBurst = await burst(K3, "203.0.113.30", 300);
    const rvAdded = rowsOfKey(twoId) - rv0;
    check(`10a. 300 calls with a revoked key from one address: ${API_FAILED_AUTH_PER_MINUTE} answer 401, then 429 (counted as a key that can't be used), and the use log gains one row, not 300`,
      rvBurst.st[401] === API_FAILED_AUTH_PER_MINUTE && rvBurst.st[429] === 300 - API_FAILED_AUTH_PER_MINUTE && rvBurst.first429 === API_FAILED_AUTH_PER_MINUTE + 1 && rvAdded === 1,
      `${JSON.stringify(rvBurst.st)} first429=${rvBurst.first429} rows=${rvAdded}`);
    const chosenId = Number(chosen.j.api_key.id), orphanId = Number(made4.j.api_key.id);
    sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", chosenId);
    const ex0 = rowsOfKey(chosenId), or0 = rowsOfKey(orphanId);
    const exBurst = await burst(K2, "203.0.113.32", 40), orBurst = await burst(made4.j.key, "203.0.113.33", 40);
    const exAdded = rowsOfKey(chosenId) - ex0, orAdded = rowsOfKey(orphanId) - or0;
    sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run(new Date(realNow() + 86400000).toISOString(), chosenId);
    nextMinute();
    const rvNext = await v1("/api/v1/labs", K3, { ip: "203.0.113.31" });
    const rvAddedNext = rowsOfKey(twoId) - rv0;
    check("10b. an expired key and an orphaned key go the same way (40 calls each: 30 answer 401, 10 answer 429, one row each); the next minute the revoked key may write one more row",
      exBurst.st[401] === 30 && exBurst.st[429] === 10 && exAdded === 1 && orBurst.st[401] === 30 && orBurst.st[429] === 10 && orAdded === 1 && rvNext.s === 401 && rvAddedNext === 2,
      `${JSON.stringify(exBurst.st)} ${exAdded} | ${JSON.stringify(orBurst.st)} ${orAdded} | ${show(rvNext)} ${rvAddedNext}`);
    // 10c. The limiter reads the address the proxy appends (the last X-Forwarded-For entry), and a good key is never held back by it.
    nextMinute();
    const LAST = "203.0.113.40";
    for (let i = 0; i < API_FAILED_AUTH_PER_MINUTE; i++) await v1("/api/v1/labs", `vla_${String(i).padStart(43, "C")}`, { ip: `10.9.${i}.1, ${LAST}` });
    const forgedBad = await v1("/api/v1/labs", `vla_${"D".repeat(43)}`, { ip: `10.9.250.1, ${LAST}` });
    const forgedGood = await v1("/api/v1/labs", K1, { ip: `10.9.251.1, ${LAST}` });
    const lastUse = sqlite.prepare("SELECT ip_address FROM api_key_uses WHERE api_key_id = ? ORDER BY id DESC LIMIT 1").get(k1Id) as any;
    check(`10c. ${API_FAILED_AUTH_PER_MINUTE} wrong keys under ${API_FAILED_AUTH_PER_MINUTE} different forged first X-Forwarded-For entries all count against the address the proxy appended (the next wrong key 429); a good key from that address still reads (200); the use log records that address, never the forged one`,
      forgedBad.s === 429 && Number(forgedBad.h.get("retry-after")) >= 1 && forgedGood.s === 200 && lastUse?.ip_address === LAST, `${show(forgedBad)} | ${show(forgedGood)} | ${JSON.stringify(lastUse)}`);
    // 10d. One organization's keys share 120 requests a minute.
    nextMinute();
    const oa = await make(OWNER, ORG1, { name: "Org limit A" }), ob = await make(OWNER, ORG1, { name: "Org limit B" }), oc = await make(OWNER, ORG1, { name: "Org limit C" });
    let orgOk = 0;
    for (const k of [oa.j.key, ob.j.key]) for (let i = 0; i < API_RATE_LIMIT_PER_MINUTE; i++) if ((await v1("/api/v1/labs", k)).s === 200) orgOk++;
    const orgOver = await v1("/api/v1/labs", oc.j.key), otherOrg = await v1("/api/v1/labs", KY);
    const orgRetry = Number(orgOver.h.get("retry-after"));
    check(`10d. one organization's keys share ${API_ORG_RATE_LIMIT_PER_MINUTE} requests a minute: two keys make ${API_ORG_RATE_LIMIT_PER_MINUTE}, a third key's next request answers 429 with Retry-After; another organization's key is unaffected`,
      orgOk === API_ORG_RATE_LIMIT_PER_MINUTE && orgOver.s === 429 && orgOver.j.code === "RATE_LIMITED" && /organization/.test(orgOver.j.error) && orgRetry >= 1 && orgRetry <= 60 && otherOrg.s === 200,
      `${orgOk} ${show(orgOver)} retry=${orgRetry} other=${otherOrg.s}`);
    // 10e, 10f. Competency and verification coverage are kept 60 seconds, per organization, laboratory, endpoint and day.
    nextMinute();
    const totalOf = async (key: string, lab: number, ep: string) => { const r = await v1(`/api/v1/labs/${lab}/${ep}`, key); return r.s === 200 ? Number(r.j.total) : -r.s; };
    const c0 = await totalOf(K1, X1, "competency"), cv0 = await totalOf(K1, X1, "verification-coverage");
    emp(SL1, X1, "Made-up", "Cached");
    test(m1, B, "Chloride");
    const c1 = await totalOf(K1, X1, "competency"), cv1 = await totalOf(K1, X1, "verification-coverage");
    nextMinute();
    const c2 = await totalOf(K1, X1, "competency"), cv2 = await totalOf(K1, X1, "verification-coverage");
    check("10e. competency and verification coverage are kept 60 seconds: a person and a test added meanwhile show only once the minute has passed",
      c0 > 0 && c1 === c0 && cv1 === cv0 && c2 === c0 + 1 && cv2 > cv0, `competency ${c0} ${c1} ${c2}; coverage ${cv0} ${cv1} ${cv2}`);
    nextMinute();
    const m0 = await totalOf(K1, X2, "competency");
    emp(SL1, X2, "Made-up", "Moved");
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id = ?").run(ORG2, X2);
    const yRead = await totalOf(KY, X2, "competency"), k1Gone = await totalOf(K1, X2, "competency");
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id = ?").run(ORG1, X2);
    const k1Back = await totalOf(K1, X2, "competency");
    check("10f. the cache is kept per organization: once the lab moves to another organization, that organization's key works it out fresh (sees the person added) and the first organization's key gets 404; moved back, the first reads its own copy",
      m0 === 0 && yRead === 1 && k1Gone === -404 && k1Back === 0, `${m0} ${yRead} ${k1Gone} ${k1Back}`);

    // ── 9. Purge and export ──
    nextMinute();
    check("9a. the three tables are classified: keys and their labs never exported (the hash is a sign-in secret); the use log is the lab's access log",
      EXPORT_TABLES.api_keys?.scope.kind === "exclude" && EXPORT_TABLES.api_key_labs?.scope.kind === "exclude" && EXPORT_TABLES.api_key_uses?.scope.kind === "lab"
        && ["api_keys", "api_key_labs", "api_key_uses"].every((t) => purgeRule(t)?.kind === "delete"), JSON.stringify([EXPORT_TABLES.api_keys, EXPORT_TABLES.api_key_uses]));
    const XE = labOf("Empty Lab", OWNER, { organization_id: ORG1 });
    const madeE = await make(OWNER, ORG1, { name: "Empty lab key", labScope: "chosen", labIds: [XE] });
    await v1(`/api/v1/labs/${XE}/readiness`, madeE.j.key);
    const beforePurge = [Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_key_labs WHERE lab_id = ?").get(XE) as any).n), Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_key_uses WHERE lab_id = ?").get(XE) as any).n)];
    const purged = await session("POST", "/api/admin/purge-orphan-lab", null, { secret: process.env.ADMIN_SECRET || "test-admin-secret", labId: XE, confirm: true });
    const afterPurge = [Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_key_labs WHERE lab_id = ?").get(XE) as any).n), Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_key_uses WHERE lab_id = ?").get(XE) as any).n)];
    check("9b. the orphan-lab purge takes the lab out of every key and its lines of the use log (the key stays)", JSON.stringify(beforePurge) === "[1,1]" && purged.s === 200 && JSON.stringify(afterPurge) === "[0,0]" && !!sqlite.prepare("SELECT 1 FROM api_keys WHERE id = ?").get(madeE.j.api_key.id),
      `${beforePurge} ${show(purged)} ${afterPurge}`);
    const org2Keys = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE organization_id = ?").get(ORG2) as any).n);
    const org2Uses = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_key_uses WHERE organization_id = ?").get(ORG2) as any).n);
    const org1Keys = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE organization_id = ?").get(ORG1) as any).n);
    const planned: any = planCustomerPurge(sqlite, { organizationId: ORG2 });
    const ok = !!planned.plan && planned.plan.rowsByTable.api_keys === org2Keys && planned.plan.rowsByTable.api_key_uses === org2Uses;
    if (planned.plan) applyCustomerPurge(sqlite, planned.plan, planned.internal);
    const left2 = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE organization_id = ?").get(ORG2) as any).n) + Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_key_uses WHERE organization_id = ?").get(ORG2) as any).n);
    const left1 = Number((sqlite.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE organization_id = ?").get(ORG1) as any).n);
    check("9c. the organization's customer purge plans and takes its keys and use log, and leaves another organization's keys", ok && org2Keys === 1 && org2Uses > 0 && left2 === 0 && left1 === org1Keys,
      `${JSON.stringify(planned.plan?.rowsByTable ? { k: planned.plan.rowsByTable.api_keys, u: planned.plan.rowsByTable.api_key_uses } : planned)} org2 ${org2Keys}/${org2Uses} left ${left2} org1 ${org1Keys}->${left1}`);

    // ── 6b. Wrong keys from one address ──
    nextMinute();
    const ADDR = "203.0.113.9";
    for (let i = 0; i < API_FAILED_AUTH_PER_MINUTE; i++) await v1("/api/v1/labs", `vla_${String(i).padStart(43, "B")}`, { ip: ADDR });
    const slowed = await v1("/api/v1/labs", `vla_${"E".repeat(43)}`, { ip: ADDR });
    const goodFromSlowed = await v1("/api/v1/labs", K1, { ip: ADDR }), elsewhereBad = await v1("/api/v1/labs", `vla_${"F".repeat(43)}`, { ip: "203.0.113.10" });
    check(`6b. after ${API_FAILED_AUTH_PER_MINUTE} wrong keys from one address in a minute, the next wrong key from it answers 429 with Retry-After; a good key from that address still reads (200), so nobody's bad attempts lock a working system out; another address is still told 401`,
      slowed.s === 429 && Number(slowed.h.get("retry-after")) >= 1 && goodFromSlowed.s === 200 && elsewhereBad.s === 401, `${show(slowed)} | ${goodFromSlowed.s} | ${elsewhereBad.s}`);
  } finally {
    server.close();
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll checks passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
