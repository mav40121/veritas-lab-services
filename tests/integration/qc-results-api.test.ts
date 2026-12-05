// tests/integration/qc-results-api.test.ts
//
// QC results through the API (B27, 2026-12-04; server/apiQcResults.ts, server/apiKeys.ts, server/apiV1.ts, server/qcFileImport.ts,
// shared/apiAccess.ts). Made-up people, two organizations and their labs on a fresh database, through the real routes. It checks:
//   0. the gap before: a key could only read; sending results with B19's Read key is refused and nothing is stored
//   1. keys: a QC results key is made only by an organization's owner with the password again (none or a wrong one makes nothing);
//      the kind is kept and listed; an org admin, a lab-only admin and Veritas support (even holding org_owner) are refused; both
//      kinds count toward the one cap of 25 active keys; a kind that isn't one is refused
//   2. kinds: a Read key can't send (403 WRONG_KEY_KIND) and a QC key can't use any read endpoint (403 WRONG_KEY_KIND)
//   3. reach: another organization's lab, a lab outside a chosen-labs key and an unknown id answer 404, and nothing is stored
//   4. a stored run is judged by the lab's rules exactly as a typed run (a 1-3s result reads rejected and needing a corrective
//      action from a person); it says Received through the API and the key's name, never a person, on the run list and the chart;
//      the missing-corrective-action list holds it until a person files one
//   5. duplicates: a resent result_id is a duplicate, never a second run; the same id twice in one request; a run already on file
//   6. an unknown field (in a result or beside results) refuses the whole request with 400 naming it; patient information too
//   7. 501 results answer 413, and so does a body over the cap; nothing is stored
//   8. per result: a future time, no offset, a value that isn't a number, a missing field are refused with the reason; the rest of
//      the request is stored
//   9. waiting to be matched: an unknown test, lot or one with no analyzer waits (not lost); the lab's VeritaQC editor matches it
//      once and it is stored; the next send matches by itself; a lot added later is stored on "check again"; the status reads stored
//  10. a month whose review is signed: the run is marked added after the review and the review row never changes
//  11. taking a submission back: runs with no corrective action are voided, one with a corrective action stays, its waiting
//      results are withdrawn; the status says so; a resend of a taken-back id is a duplicate
//  12. results waiting more than 30 days are dropped, with an audit row; the list and the status say so
//  13. who, in the app: non-editors (view-only, Staff login, another lab's owner) are refused the waiting list and matching; Veritas
//      support reads and can't match or take back; a seat with B24's import switch off can't either; the API send is a key's
//  14. status: by submission and by result_id, this key's own only (another QC key 404)
//  15. revoked and expired keys answer 401; the 61st request in a minute answers 429
//  16. records: an audit row per submission under the key's name (user 0), the use log's rows, last_used_at
//  17. every documented field is in the live answers; export, the customer purge and the orphan-lab purge take the new tables
// The coordinator's security review (2026-12-04), on top of the first commit:
//  18. a result with no analyzer is the run it copies: sent twice under two ids, a copy of a typed run, twice in one request, and on
//      the matching path, it is a duplicate, never a second run; a voided run's reason and run number never reach the sender
//  19. a waiting result is dropped, with why, when its key is revoked, expires or no longer reaches the lab; a match then stores none
//  20. results a minute: 1,000 per key and 2,000 per organization (429); a resend writes no row (refused and refreshed, or the first
//      answer back), a corrected one is judged; answers that stored nothing go after 90 days and stored ones stay
//  21. /api/v1 has its own 512 KB parser: a larger body is 413 before it is read, a body that isn't JSON 400 in the API's shape, and
//      the app's other routes keep the 5 MB limit
// (4e and 14 also check the daily review feed and the monthly review PDF mark an API run, and another key's id is a duplicate named
// without its ids.)
// Run: rm -f .tmp-qc-results-api.db && DB_PATH=.tmp-qc-results-api.db JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx tests/integration/qc-results-api.test.ts
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === "" ? "" : `  :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
};

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { wallClock } = await import("../../shared/qcImportRules");
  const { API_QC_ENDPOINTS, API_QC_RESULT_ANSWER_FIELDS, API_QC_MAX_RESULTS, API_RATE_LIMIT_PER_MINUTE, API_KEYS_PER_ORGANIZATION_MAX } = await import("../../shared/apiAccess");
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { apiV1BodyParsers } = await import("../../server/apiV1");
  const { pruneSettledAnswers } = await import("../../server/apiQcResults");
  const { buildMonthlyReviewPayload } = await import("../../server/qcMonthlyReviewPayload");
  const { purgeRule, planCustomerPurge } = await import("../../server/customerPurge");
  const { routeFunction } = await import("../../shared/functionPermissions");
  // The limits are minute windows on Date.now(); a section that counts starts a new minute by moving the clock ahead.
  const realNow = Date.now.bind(Date);
  let shiftMs = 0;
  Date.now = () => realNow() + shiftMs;
  const nextMinute = () => { shiftMs += 61_000; };

  const app = express();
  app.use("/api/v1", ...apiV1BodyParsers(express)); // as server/index.ts mounts it: the API's own 512 KB parser first
  app.use(express.json({ limit: "5mb" })); // production's parser limit for every other route (server/index.ts)
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Made", "up", "Qc", "27!"].join("-");
  const nowIso = () => new Date(Date.now()).toISOString();
  const parse = async (r: Response) => { const text = await r.text(); let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ } return { s: r.status, j, text, h: r.headers }; };
  const call = async (method: string, p: string, body?: unknown, token?: string) =>
    parse(await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const v1 = async (method: string, p: string, key: string | null, body?: unknown, opts: { raw?: string; ip?: string; type?: string } = {}) =>
    parse(await fetch(base + p, {
      method, headers: { "Content-Type": opts.type ?? "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}), "X-Forwarded-For": opts.ip ?? "198.51.100.27" },
      body: opts.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    }));
  const show = (r: { s: number; text: string }) => `${r.s} ${r.text.slice(0, 300)}`;
  const n = (q: string, ...a: unknown[]) => Number((sqlite.prepare(q).get(...a) as any)?.n ?? 0);
  const one = (q: string, ...a: unknown[]) => sqlite.prepare(q).get(...a) as any;

  // ── People, two organizations and their labs ──
  const register = async (tag: string, name: string) => {
    const email = `b27-${tag}-${realNow()}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const id = Number(reg.j.user?.id ?? reg.j.id ?? one("SELECT id FROM users WHERE email = ?", email)?.id);
    return { email, name, id, token: reg.j.token as string };
  };
  const relogin = async (u: { email: string }) => (await call("POST", "/api/auth/login", { email: u.email, password: PW })).j.token as string;
  const provision = async (owner: { email: string }, labName: string) => (await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: owner.email, labName, plan: "hospital", isWarehouse: true })).j.labId as number;
  const OWNER = await register("owner", "Made-up Owner Larkspur");
  const OWNER2 = await register("owner2", "Made-up Owner Teasel");
  const ORGADMIN = await register("orgadmin", "Made-up Org Admin Juniper");
  const LABADMIN = await register("labadmin", "Made-up Lab Admin Sorrel");
  const EDITOR = await register("editor", "Made-up Editor Rowan");
  const VIEWER = await register("viewer", "Made-up Viewer Alder");
  const STAFF = await register("staff", "Made-up Staff Hazel");
  const NOIMPORT = await register("noimport", "Made-up Editor Bryony");
  const SUPPORT = await register("support", "Made-up Support Yarrow");
  const SUPPORT2 = await register("support2", "Made-up Support Vervain");
  const X1 = await provision(OWNER, "Made-up North Lab"), X2 = await provision(OWNER, "Made-up South Lab");
  // An empty lab of the organization, written straight in (no members or records), for the orphan-lab purge.
  const labCols = sqlite.prepare("PRAGMA table_info(labs)").all() as { name: string; notnull: number; dflt_value: any }[];
  const labRow: Record<string, unknown> = { lab_name: "Made-up Empty Lab", owner_user_id: OWNER.id, plan: "hospital", time_zone: "America/New_York" };
  for (const c of labCols) if (c.notnull && c.dflt_value == null && !(c.name in labRow) && c.name !== "id") labRow[c.name] = /_at$|date/i.test(c.name) ? "2026-11-10T00:00:00Z" : /count|_id$|is_|credits/i.test(c.name) ? 0 : "made-up";
  const XE = Number(sqlite.prepare(`INSERT INTO labs (${Object.keys(labRow).join(",")}) VALUES (${Object.keys(labRow).map((k) => "@" + k).join(",")})`).run(labRow).lastInsertRowid);
  const Y1 = await provision(OWNER2, "Made-up Other System Lab");
  const now0 = nowIso();
  for (const u of [OWNER, OWNER2, ORGADMIN, LABADMIN, EDITOR, VIEWER, STAFF, NOIMPORT, SUPPORT, SUPPORT2]) sqlite.prepare("UPDATE users SET has_completed_onboarding = 1, plan = 'hospital' WHERE id = ?").run(u.id);
  const ORG1 = Number(sqlite.prepare("INSERT INTO organizations (name, billing_owner_user_id, plan, created_at, updated_at) VALUES (?, ?, 'enterprise', ?, ?)").run("Made-up Health System", OWNER.id, now0, now0).lastInsertRowid);
  const ORG2 = Number(sqlite.prepare("INSERT INTO organizations (name, billing_owner_user_id, plan, created_at, updated_at) VALUES (?, ?, 'enterprise', ?, ?)").run("Made-up Other System", OWNER2.id, now0, now0).lastInsertRowid);
  const orgMember = (org: number, u: number, role: string) => sqlite.prepare("INSERT INTO organization_members (organization_id, user_id, org_role, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)").run(org, u, role, now0, now0);
  orgMember(ORG1, OWNER.id, "org_owner"); orgMember(ORG1, ORGADMIN.id, "org_admin"); orgMember(ORG1, SUPPORT.id, "org_owner"); orgMember(ORG2, OWNER2.id, "org_owner");
  sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id IN (?, ?)").run(SUPPORT.id, SUPPORT2.id);
  sqlite.prepare("UPDATE labs SET organization_id = ?, is_demo = 0, time_zone = 'America/New_York', vls_support_access = 1 WHERE id IN (?, ?, ?)").run(ORG1, X1, X2, XE);
  sqlite.prepare("UPDATE labs SET organization_id = ?, is_demo = 0, time_zone = 'America/New_York' WHERE id = ?").run(ORG2, Y1);
  const seat = (u: { email: string; id: number }, lab: number, perms: string, type = "active", staffEmployee: number | null = null) => {
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)").run(lab, u.id, now0, now0, now0);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(lab, u.id);
    sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type, staff_employee_id) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`)
      .run(OWNER.id, u.email, u.id, now0, now0, perms, `b27-${u.id}-${realNow()}`, lab, type, staffEmployee);
  };
  seat(EDITOR, X1, '{"mode":"edit_all"}');
  seat(VIEWER, X1, '{"mode":"view_all"}');
  seat(NOIMPORT, X1, '{"mode":"edit_all","functions":{"import":false}}');
  const SL = Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000027', ?, ?, ?)").run(OWNER.id, X1, now0, now0).lastInsertRowid);
  const EMP = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, 'Hazel', 'Made-up', 'active', ?, ?)").run(SL, X1, OWNER.id, now0, now0).lastInsertRowid);
  seat(STAFF, X1, '{"mode":"view_all"}', "staff_portal", EMP);
  sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'admin', 'active', 1, ?, ?, ?)").run(X1, LABADMIN.id, now0, now0, now0);
  for (const u of [OWNER, EDITOR, VIEWER, STAFF, NOIMPORT, LABADMIN, ORGADMIN, OWNER2]) { sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(u.id); (u as any).token = await relogin(u); }
  const jwt = (await import("jsonwebtoken")).default;
  for (const u of [SUPPORT, SUPPORT2]) (u as any).token = jwt.sign({ svc: true, userId: u.id }, process.env.JWT_SECRET!, { expiresIn: "30m" });

  // X1's analyzer and control lots (mean 100, SD 2 unless said). G-T is G-1's twin, for the typed comparison.
  const MAP = Number(sqlite.prepare("INSERT INTO veritamap_maps (user_id, lab_id, name, instruments, created_at, updated_at) VALUES (?, ?, 'Core lab', '[]', ?, ?)").run(OWNER.id, X1, now0, now0).lastInsertRowid);
  const A = Number(sqlite.prepare("INSERT INTO veritamap_instruments (map_id, instrument_name, nickname, role, category, created_at) VALUES (?, 'Made-up 500', 'Analyzer A', 'Primary', 'Chemistry', ?)").run(MAP, now0).lastInsertRowid);
  const lot = (lab: number, analyte: string, level: string, lotNo: string, mean = 100, sd = 2) =>
    Number(sqlite.prepare("INSERT INTO qc_control_lots (lab_id, analyte, level, lot_number, mfr_mean, mfr_sd, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)").run(lab, analyte, level, lotNo, mean, sd, now0, now0).lastInsertRowid);
  const G1 = lot(X1, "Glucose", "Level 1", "G-1"), GT = lot(X1, "Glucose", "Level 1", "G-T"), G2 = lot(X1, "Glucose", "Level 2", "G-2", 200, 4);
  const N1 = lot(X1, "Sodium", "Level 1", "N-1", 140, 2);
  lot(Y1, "Glucose", "Level 1", "G-1");
  // A result time this many minutes ago, as ISO with Z, or with the -05:00 offset.
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const agoOffset = (min: number) => `${new Date(Date.now() - min * 60_000 - 5 * 3600_000).toISOString().slice(0, 19)}-05:00`;
  const res = (id: string, value: number, min: number, extra: Record<string, unknown> = {}) => ({ result_id: id, test: "Glucose", level: "Level 1", lot: "G-1", value, result_time: ago(min), instrument: "Analyzer A", unit: "mg/dL", ...extra });
  const post = (lab: number, key: string | null, results: unknown[], ip?: string) => v1("POST", `/api/v1/labs/${lab}/qc-results`, key, { results }, { ip });
  const runs = (lab = X1) => n("SELECT COUNT(*) AS n FROM qc_results WHERE lab_id = ?", lab);
  const make = (u: { id: number; name: string; token?: string }, org: number, body: Record<string, unknown>) =>
    call("POST", `/api/organizations/${org}/api-keys`, { typedName: u.name, password: PW, ...body }, (u as any).token);

  try {
    // ── 0. Before ──
    const readKey = await make(OWNER, ORG1, { name: "Data warehouse" });
    const RK: string = readKey.j.key;
    const before = await post(X1, RK, [res("PRE-1", 100, 30)]);
    check("0. before: B19's key only reads; sending results with it is refused (403 WRONG_KEY_KIND) and nothing is stored; the key reads as before",
      readKey.s === 201 && readKey.j.api_key.kind === "read" && before.s === 403 && before.j.code === "WRONG_KEY_KIND" && runs() === 0 && n("SELECT COUNT(*) AS n FROM qc_api_submissions") === 0
        && (await v1("GET", `/api/v1/labs/${X1}/readiness`, RK)).s === 200, show(before));

    // ── 1. Keys ──
    const noPw = await make(OWNER, ORG1, { name: "QC middleware", kind: "qc_results", password: undefined });
    const wrongPw = await make(OWNER, ORG1, { name: "QC middleware", kind: "qc_results", password: ["not", "it"].join("-") });
    const badKind = await make(OWNER, ORG1, { name: "QC middleware", kind: "write_everything" });
    const keys0 = n("SELECT COUNT(*) AS n FROM api_keys");
    check("1a. a QC results key needs the owner's name and password again (none 400, wrong 401) and a kind that is one (400 KIND_INVALID); nothing stored",
      noPw.s === 400 && wrongPw.s === 401 && badKind.s === 400 && badKind.j.code === "KIND_INVALID" && keys0 === 1, [noPw, wrongPw, badKind].map(show).join(" | "));
    const qcMade = await make(OWNER, ORG1, { name: "Chemistry middleware", kind: "qc_results", labScope: "chosen", labIds: [X1] });
    const QK: string = qcMade.j.key;
    const qkRow = one("SELECT * FROM api_keys WHERE id = ?", qcMade.j.api_key?.id);
    const qkAudit = one("SELECT after_json FROM audit_log WHERE entity_type = 'api_key' AND entity_id = ?", String(qkRow?.id));
    const list = await call("GET", "/api/api-keys", undefined, (OWNER as any).token);
    const listed = (list.j.organizations?.[0]?.keys || []).find((k: any) => k.id === qkRow?.id);
    check("1b. the owner makes a QC results key for one chosen lab: shown once, stored as a hash with kind qc_results; the list and the audit row name the kind",
      qcMade.s === 201 && /^vla_/.test(QK) && qkRow?.kind === "qc_results" && qkRow?.lab_scope === "chosen" && listed?.kind === "qc_results" && JSON.parse(qkAudit.after_json).kind === "qc_results"
        && !JSON.stringify(list.j).includes(QK), `${show(qcMade)} | ${JSON.stringify(listed)}`);
    const keys1 = n("SELECT COUNT(*) AS n FROM api_keys");
    const refused = {
      orgAdmin: await make(ORGADMIN, ORG1, { name: "X", kind: "qc_results" }), labAdmin: await make(LABADMIN, ORG1, { name: "X", kind: "qc_results" }),
      support: await make(SUPPORT, ORG1, { name: "X", kind: "qc_results" }), editor: await make(EDITOR, ORG1, { name: "X", kind: "qc_results" }),
      otherOwner: await make(OWNER2, ORG1, { name: "X", kind: "qc_results" }),
    };
    check("1c. refused and nothing stored: an org admin (403 ORG_OWNER_ONLY), a lab-only admin (403), Veritas support holding org_owner (403 VLS_SUPPORT_CANNOT_MANAGE_KEYS), an editor (403), another organization's owner (404)",
      refused.orgAdmin.s === 403 && refused.orgAdmin.j.code === "ORG_OWNER_ONLY" && refused.labAdmin.s === 403 && refused.labAdmin.j.code === "ORG_OWNER_ONLY"
        && refused.support.s === 403 && refused.support.j.code === "VLS_SUPPORT_CANNOT_MANAGE_KEYS" && refused.editor.s === 403 && refused.otherOwner.s === 404 && n("SELECT COUNT(*) AS n FROM api_keys") === keys1,
      Object.entries(refused).map(([k, r]) => `${k} ${r.s} ${r.j.code}`).join(", "));
    // Both kinds count toward one cap: fill to the cap with made-up active rows, then one more of either kind is refused.
    const filler: number[] = [];
    const active = () => n("SELECT COUNT(*) AS n FROM api_keys WHERE organization_id = ? AND revoked_at IS NULL", ORG1);
    for (let i = active(); i < API_KEYS_PER_ORGANIZATION_MAX; i++) {
      filler.push(Number(sqlite.prepare("INSERT INTO api_keys (organization_id, name, kind, key_prefix, key_hash, lab_scope, created_by_user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 'all', ?, ?, ?)")
        .run(ORG1, `Filler ${i}`, i % 2 ? "qc_results" : "read", `vla_fill${String(i).padStart(4, "0")}`, "0".repeat(64), OWNER.id, nowIso(), new Date(realNow() + 86400000 * 30).toISOString()).lastInsertRowid));
    }
    const overQc = await make(OWNER, ORG1, { name: "One too many", kind: "qc_results" }), overRead = await make(OWNER, ORG1, { name: "One too many", kind: "read" });
    for (const id of filler) sqlite.prepare("DELETE FROM api_keys WHERE id = ?").run(id);
    check(`1d. both kinds count toward the one cap of ${API_KEYS_PER_ORGANIZATION_MAX} active keys: at the cap, a QC key and a Read key are both refused (409 TOO_MANY_KEYS)`,
      overQc.s === 409 && overQc.j.code === "TOO_MANY_KEYS" && overRead.s === 409, `${show(overQc)} | ${show(overRead)}`);

    // ── 2. Kinds ──
    nextMinute();
    const readPaths = ["/api/v1/labs", `/api/v1/labs/${X1}/readiness`, `/api/v1/labs/${X1}/competency`, `/api/v1/labs/${X1}/verification-coverage`, `/api/v1/labs/${X1}/qc-summary`, `/api/v1/labs/${X1}/findings`, `/api/v1/labs/${X1}/documents`];
    const qcOnRead = await Promise.all(readPaths.map((p) => v1("GET", p, QK)));
    const readOnStatus = await v1("GET", `/api/v1/labs/${X1}/qc-results?result_id=anything`, RK);
    check("2. a QC results key is refused on every read endpoint (403 WRONG_KEY_KIND), and a Read key can't read a submission's status either",
      qcOnRead.every((r) => r.s === 403 && r.j.code === "WRONG_KEY_KIND") && readOnStatus.s === 403 && readOnStatus.j.code === "WRONG_KEY_KIND", [...qcOnRead, readOnStatus].map(show).join(" | "));

    // ── 3. Reach ──
    const outside = await Promise.all([X2, Y1, XE, 999999].map((lab) => post(lab, QK, [res("REACH-1", 100, 30)])));
    check("3. outside the key's reach answers 404 LAB_NOT_FOUND alike: the organization's lab not chosen, another organization's lab, an unknown id; nothing stored",
      outside.every((r) => r.s === 404 && r.j.code === "LAB_NOT_FOUND") && runs(X2) === 0 && runs(Y1) === 0 && n("SELECT COUNT(*) AS n FROM qc_api_submissions") === 0, outside.map(show).join(" | "));

    // ── 4. A stored run, judged as a typed one ──
    const typed = await call("POST", `/api/labs/${X1}/qc/results`, { control_lot_id: GT, result_value: 107, result_date: wallClock(Date.now() - 60 * 60_000, "America/New_York").date, run_time: wallClock(Date.now() - 60 * 60_000, "America/New_York").time.slice(0, 5), map_instrument_id: A }, (OWNER as any).token);
    const first = await post(X1, QK, [res("CHEM1-0001", 107, 60), res("CHEM1-0002", 100.4, 50, { result_time: agoOffset(50) })]);
    const r0 = first.j.results?.[0], r1 = first.j.results?.[1];
    const run0 = one("SELECT * FROM qc_results WHERE id = ?", r0?.run_id);
    const typedRules = (typed.j.violations || []).map((v: any) => `${v.rule_code}:${v.severity}`).sort().join(",");
    const apiRules = (r0?.rules || []).map((v: any) => `${v.rule}:${v.severity}`).sort().join(",");
    check("4a. stored and judged by the lab's rules exactly as a typed run of the same value on a twin lot: 107 (3.5 SD) reads rejected, 1-3s, needs a corrective action; 100.4 accepted",
      first.s === 200 && first.j.counts.stored === 2 && r0.status === "stored" && r0.verdict === "rejected" && apiRules.includes("1-3s:rejection") && apiRules === typedRules
        && r0.needs_corrective_action === true && r1.status === "stored" && r1.verdict === "accepted" && r1.rules.length === 0 && r1.needs_corrective_action === false,
      `${show(first)} | typed ${typedRules}`);
    check("4b. the run names its submission and no person (operator empty), its analyzer from the test menu, its time on the lab's clock (the -05:00 offset read right)",
      !!run0 && run0.api_submission_id === first.j.submission_id && run0.operator_user_id === null && run0.map_instrument_id === A && run0.control_lot_id === G1
        && one("SELECT run_time FROM qc_results WHERE id = ?", r1.run_id).run_time.slice(0, 5) === wallClock(Date.now() - 50 * 60_000, "America/New_York").time.slice(0, 5), JSON.stringify(run0));
    const listRuns = await call("GET", `/api/labs/${X1}/qc/results?control_lot_id=${G1}`, undefined, (OWNER as any).token);
    const shown = (listRuns.j.results || []).find((r: any) => r.id === r0.run_id);
    const line = await call("GET", `/api/labs/${X1}/qc/line?analyte=Glucose&level=${encodeURIComponent("Level 1")}`, undefined, (OWNER as any).token);
    const point = (line.j.points || []).find((p: any) => p.id === r0.run_id), typedPoint = (line.j.points || []).find((p: any) => p.id === typed.j.result_id);
    const missing = await call("GET", `/api/labs/${X1}/qc/recent?status=missing_ca`, undefined, (OWNER as any).token);
    check("4c. on VeritaQC the run says Received through the API with the key's name (no person), it is on the Levey-Jennings line marked, and it waits on the missing-corrective-action list",
      shown?.api?.key_name === "Chemistry middleware" && shown?.operator_user_id === null && shown?.violations?.some((v: any) => v.rule_code === "1-3s")
        && point?.api?.key_name === "Chemistry middleware" && point?.is_rejection === true && typedPoint?.api === null
        && (missing.j.results || []).some((r: any) => r.id === r0.run_id), `${JSON.stringify(shown?.api)} | ${JSON.stringify(point)} | ${show(missing)}`);
    const recent = await call("GET", `/api/labs/${X1}/qc/recent`, undefined, (OWNER as any).token);
    const recentRun = (recent.j.results || []).find((r: any) => r.id === r0.run_id);
    const runDay0 = one("SELECT result_date FROM qc_results WHERE id = ?", r0.run_id).result_date as string;
    const pdfPayload: any = buildMonthlyReviewPayload(sqlite, X1, one("SELECT * FROM qc_control_lots WHERE id = ?", G1), one("SELECT * FROM labs WHERE id = ?", X1), Number(runDay0.slice(0, 4)), Number(runDay0.slice(5, 7)));
    const pdfRun = (pdfPayload.results || []).find((r: any) => r.id === r0.run_id);
    check("4e. the daily review feed marks the run Received through the API with the key's name (as it marks an imported one), and the monthly review PDF prints the key as its operator",
      recentRun?.api?.key_name === "Chemistry middleware" && pdfRun?.operator_name === "received through the API from Chemistry middleware", `${JSON.stringify(recentRun?.api)} | ${JSON.stringify(pdfRun?.operator_name)}`);
    const ca = await call("POST", `/api/labs/${X1}/qc/corrective-actions`, { qc_result_id: r0.run_id, action_taken: "Made-up: recalibrated and reran", status: "resolved" }, (EDITOR as any).token);
    const afterCa = await v1("GET", `/api/v1/labs/${X1}/qc-results?result_id=CHEM1-0001`, QK);
    check("4d. a person files the corrective action in the app (the API can't); the status then reads rejected with none still needed",
      ca.s === 200 && afterCa.s === 200 && afterCa.j.result.verdict === "rejected" && afterCa.j.result.needs_corrective_action === false, `${show(ca)} | ${show(afterCa)}`);

    // ── 5. Duplicates ──
    const runs5 = runs(), rows0001 = n("SELECT COUNT(*) AS n FROM qc_api_results WHERE sender_id = 'CHEM1-0001'");
    const time0001 = one("SELECT result_time FROM qc_api_results WHERE sender_id = 'CHEM1-0001'").result_time as string;
    const again = await post(X1, QK, [res("CHEM1-0001", 107, 0, { result_time: time0001 }), res("CHEM1-0003", 99.8, 40), res("CHEM1-0003", 99.8, 40), res("NEW-ID-SAME-RUN", 107, 0, { result_time: time0001 })]);
    const a = again.j.results || [];
    check("5. the same key sending a result_id again gets its first answer back (stored, the same run) and writes no row; the same id twice in one request is a duplicate; a new id for a run already on file is a duplicate that says only that it is on file (no run number)",
      again.s === 200 && a[0]?.status === "stored" && a[0]?.run_id === r0.run_id && a[1]?.status === "stored" && a[2]?.status === "duplicate" && /also results\[1\]/.test(a[2]?.reason)
        && a[3]?.status === "duplicate" && /^Already on file in this laboratory/.test(a[3]?.reason) && !/#/.test(a[3]?.reason) && !a[3]?.reason.includes(String(r0.run_id))
        && runs() === runs5 + 1 && again.j.counts.duplicate === 2 && again.j.counts.sent_before === 1
        && n("SELECT COUNT(*) AS n FROM qc_api_results WHERE sender_id = 'CHEM1-0001'") === rows0001 && one("SELECT resent_count FROM qc_api_results WHERE sender_id = 'CHEM1-0001'").resent_count === 1, show(again));

    // ── 6. Unknown fields and patient information ──
    const subs6 = n("SELECT COUNT(*) AS n FROM qc_api_submissions"), runs6 = runs();
    const unknown = await post(X1, QK, [res("U-1", 100, 30), { ...res("U-2", 100, 31), patient_name: "Made-up Person" }]);
    const unknownTop = await v1("POST", `/api/v1/labs/${X1}/qc-results`, QK, { results: [res("U-3", 100, 32)], mrn: "12345678" });
    const phi = await post(X1, QK, [res("U-4", 100, 33, { instrument: "MRN 12345678" })]);
    const phiTime = await post(X1, QK, [res("U-5", 100, 34, { result_time: "DOB 01/02/1960" })]);
    const notJson = await v1("POST", `/api/v1/labs/${X1}/qc-results`, QK, undefined, { raw: "results=1", type: "text/plain" });
    check("6. an unknown field refuses the whole request with 400 UNKNOWN_FIELD naming it (results[1].patient_name; mrn beside results); patient information 400 PHI_REFUSED naming the field; not JSON 400; nothing stored",
      unknown.s === 400 && unknown.j.code === "UNKNOWN_FIELD" && unknown.j.field === "results[1].patient_name" && unknownTop.s === 400 && unknownTop.j.field === "mrn"
        && phi.s === 400 && phi.j.code === "PHI_REFUSED" && phi.j.field === "results[0].instrument" && phiTime.s === 400 && phiTime.j.field === "results[0].result_time" && notJson.s === 400 && notJson.j.code === "BAD_REQUEST"
        && n("SELECT COUNT(*) AS n FROM qc_api_submissions") === subs6 && runs() === runs6, [unknown, unknownTop, phi, notJson].map(show).join(" | "));

    // ── 7. Too many, too large ──
    nextMinute();
    const many = Array.from({ length: API_QC_MAX_RESULTS + 1 }, (_, i) => res(`MANY-${i}`, 100, 200 + i));
    const tooMany = await post(X1, QK, many);
    const big = await v1("POST", `/api/v1/labs/${X1}/qc-results`, QK, undefined, { raw: JSON.stringify({ results: [res("BIG-1", 100, 30)] }) + " ".repeat(600 * 1024) });
    const exactly = await post(X1, QK, many.slice(0, 3).map((r, i) => ({ ...r, result_id: `EDGE-${i}`, value: 100 + i / 10 })));
    check(`7. ${API_QC_MAX_RESULTS + 1} results answer 413 TOO_MANY_RESULTS and a body over 512 KB 413 BODY_TOO_LARGE, storing nothing; a small one still goes through`,
      tooMany.s === 413 && tooMany.j.code === "TOO_MANY_RESULTS" && big.s === 413 && big.j.code === "BODY_TOO_LARGE" && n("SELECT COUNT(*) AS n FROM qc_api_results WHERE sender_id LIKE 'MANY-%' OR sender_id = 'BIG-1'") === 0
        && exactly.s === 200 && exactly.j.counts.stored === 3, `${show(tooMany)} | ${show(big)} | ${show(exactly)}`);

    // ── 8. Refused one by one ──
    const future = new Date(Date.now() + 3 * 3600_000).toISOString();
    const mixed = await post(X1, QK, [
      res("BAD-FUTURE", 100.1, 0, { result_time: future }),
      res("BAD-NOZONE", 100.2, 0, { result_time: "2026-12-01T07:15:00" }),
      res("BAD-VALUE", 100.3, 20, { value: "100.3" }),
      { result_id: "BAD-MISSING", test: "Glucose", value: 100, result_time: ago(21) },
      res("BAD-DAY", 100.4, 0, { result_time: "2026-02-30T07:15:00Z" }),
      res("GOOD-8", 99.7, 22),
    ]);
    const m8 = mixed.j.results || [];
    check("8. each result is refused alone with its reason: a future time (the file import's refusal), no offset, a value sent as text, missing level and lot, a date that isn't real; the good one is stored",
      mixed.s === 200 && m8[0]?.status === "refused" && /in the future/.test(m8[0]?.reason) && m8[1]?.status === "refused" && /offset/.test(m8[1]?.reason)
        && m8[2]?.status === "refused" && /value must be a number/.test(m8[2]?.reason) && m8[3]?.status === "refused" && /level is required/.test(m8[3]?.reason) && /lot is required/.test(m8[3]?.reason)
        && m8[4]?.status === "refused" && /real date/.test(m8[4]?.reason) && m8[5]?.status === "stored" && mixed.j.counts.refused === 5 && mixed.j.counts.stored === 1
        // A time that doesn't read as one isn't kept as text.
        && one("SELECT result_time FROM qc_api_results WHERE sender_id = 'BAD-NOZONE'")?.result_time === null && !!one("SELECT result_time FROM qc_api_results WHERE sender_id = 'GOOD-8'")?.result_time, show(mixed));

    // ── 9. Waiting to be matched ──
    const held = await post(X1, QK, [
      res("HOLD-TEST", 99.1, 70, { test: "GLU-X" }),
      res("HOLD-LOT", 99.2, 71, { lot: "G-NEW" }),
      res("HOLD-NOANALYZER", 140.3, 72, { test: "NA-NOI", level: "Level 1", lot: "N-1", instrument: undefined }),
    ]);
    const h = held.j.results || [];
    const day30 = wallClock(Date.parse(held.j.received_at) + 30 * 86400000, "America/New_York").date;
    check("9a. an unknown test, an unknown lot and a test sent with no analyzer wait to be matched (not lost), each with why and the last day it waits; nothing is stored yet",
      held.s === 200 && held.j.counts.waiting === 3 && h.every((r: any) => r.status === "waiting" && r.run_id === null && r.waiting_until === day30) && /GLU-X/.test(h[0].reason) && /G-NEW/.test(h[1].reason),
      show(held));
    const wl = await call("GET", `/api/labs/${X1}/qc/api-results/waiting`, undefined, (EDITOR as any).token);
    const nameOf = (kind: string, text: string) => (wl.j.names || []).find((x: any) => x.kind === kind && x.text === text);
    const gluName = nameOf("analyte", "GLU-X"), noiName = nameOf("analyte", "NA-NOI"), lotName = nameOf("lot", "G-NEW");
    check("9b. the lab's VeritaQC editor sees the three on the Waiting to be matched list, with the key's name, the 30 days, and the names to choose (the file import's chooser; no analyzer is its own place)",
      wl.s === 200 && wl.j.rows.length === 3 && wl.j.waiting_days === 30 && wl.j.rows.every((r: any) => r.key_name === "Chemistry middleware") && !!gluName && gluName.contexts[0].context_key === `i:${A}`
        && !!noiName && noiName.contexts[0].context_key === "" && !!lotName && wl.j.can_match === true, show(wl));
    const match = await call("POST", `/api/labs/${X1}/qc/api-results/match`, { choices: [
      { kind: "analyte", text: "GLU-X", context_key: `i:${A}`, target: "Glucose" },
      { kind: "analyte", text: "NA-NOI", context_key: "", target: "Sodium" },
    ] }, (EDITOR as any).token);
    const holdTest = await v1("GET", `/api/v1/labs/${X1}/qc-results?result_id=HOLD-TEST`, QK);
    const storedRow = one("SELECT * FROM qc_results WHERE id = ?", holdTest.j.result?.run_id);
    check("9c. matching once stores the matched ones under their own submission (the no-analyzer one too); the lot still unknown keeps waiting; the status now reads stored with its run",
      match.s === 200 && match.j.stored === 2 && match.j.still_waiting === 1 && holdTest.j.result?.status === "stored" && storedRow?.api_submission_id === held.j.submission_id && storedRow?.control_lot_id === G1
        && n("SELECT COUNT(*) AS n FROM qc_import_names WHERE lab_id = ? AND file_text IN ('GLU-X', 'NA-NOI')", X1) === 2, `${show(match)} | ${show(holdTest)}`);
    const later = await post(X1, QK, [res("LATER-GLU-X", 99.3, 15, { test: "GLU-X" })]);
    check("9d. the match is remembered: the next send of GLU-X from that analyzer is stored at once", later.j.results?.[0]?.status === "stored", show(later));
    const GNEW = lot(X1, "Glucose", "Level 1", "G-NEW");
    const recheck = await call("POST", `/api/labs/${X1}/qc/api-results/match`, { choices: [] }, (EDITOR as any).token);
    const holdLot = await v1("GET", `/api/v1/labs/${X1}/qc-results?result_id=HOLD-LOT`, QK);
    check("9e. a lot added on VeritaQC afterwards: Check again stores the waiting result on it; the list is empty", recheck.s === 200 && recheck.j.stored === 1 && recheck.j.rows.length === 0
      && holdLot.j.result.status === "stored" && one("SELECT control_lot_id FROM qc_results WHERE id = ?", holdLot.j.result.run_id)?.control_lot_id === GNEW, `${show(recheck)} | ${show(holdLot)}`);

    // ── 10. A month whose review is signed ──
    const runDay = wallClock(Date.now() - 80 * 60_000, "America/New_York").date;
    sqlite.prepare("INSERT INTO qc_period_reviews (lab_id, control_lot_id, period_year, period_month, reviewed_by_user_id, reviewed_at, attestation_acknowledged, review_notes, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 'Made-up review', ?)")
      .run(X1, G2, Number(runDay.slice(0, 4)), Number(runDay.slice(5, 7)), OWNER.id, new Date(Date.now() - 3600_000).toISOString(), nowIso());
    const reviewBefore = JSON.stringify(sqlite.prepare("SELECT * FROM qc_period_reviews WHERE lab_id = ? AND control_lot_id = ?").all(X1, G2));
    const signedMonth = await post(X1, QK, [res("SIGNED-1", 201, 80, { level: "Level 2", lot: "G-2" })]);
    const s10 = signedMonth.j.results?.[0];
    const listG2 = await call("GET", `/api/labs/${X1}/qc/results?control_lot_id=${G2}`, undefined, (OWNER as any).token);
    check("10. a run landing in a month whose review is signed is stored and marked added after the review (answer, note and VeritaQC's list); the signed review row is unchanged",
      s10?.status === "stored" && s10.added_after_review === true && s10.notes.some((x: string) => /review is signed/.test(x)) && !!listG2.j.results?.find((r: any) => r.id === s10.run_id)?.added_after_review
        && JSON.stringify(sqlite.prepare("SELECT * FROM qc_period_reviews WHERE lab_id = ? AND control_lot_id = ?").all(X1, G2)) === reviewBefore, show(signedMonth));

    // ── 11. Taking a submission back ──
    const tb = await post(X1, QK, [
      res("TB-1", 140.5, 90, { test: "Sodium", lot: "N-1" }), res("TB-2", 150, 89, { test: "Sodium", lot: "N-1" }), res("TB-3", 1, 88, { test: "UNKNOWN-TB" }),
    ]);
    const [tb1, tb2] = tb.j.results || [];
    await call("POST", `/api/labs/${X1}/qc/corrective-actions`, { qc_result_id: tb2?.run_id, action_taken: "Made-up action", status: "open" }, (EDITOR as any).token);
    const TB = `/api/labs/${X1}/qc/api-submissions/${tb.j.submission_id}`;
    const detail = await call("GET", TB, undefined, (EDITOR as any).token);
    const tbNo = {
      viewer: await call("POST", `${TB}/take-back`, { reason: "Made-up" }, (VIEWER as any).token), staff: await call("POST", `${TB}/take-back`, { reason: "Made-up" }, (STAFF as any).token),
      support: await call("POST", `${TB}/take-back`, { reason: "Made-up" }, (SUPPORT2 as any).token), noImport: await call("POST", `${TB}/take-back`, { reason: "Made-up" }, (NOIMPORT as any).token),
      noReason: await call("POST", `${TB}/take-back`, {}, (EDITOR as any).token), other: await call("POST", `/api/labs/${Y1}/qc/api-submissions/${tb.j.submission_id}/take-back`, { reason: "x" }, (OWNER2 as any).token),
    };
    check("11a. before taking back: the submission shows 1 run that would be voided, 1 that stays (its corrective action) and 1 waiting; view-only, Staff, Veritas support and a seat with import off are refused (403), no reason 400, another customer's lab 404",
      tb.j.counts.stored === 2 && tb.j.counts.waiting === 1 && detail.s === 200 && detail.j.take_back.will_void === 1 && detail.j.take_back.waiting === 1 && detail.j.take_back.stays.length === 1
        && tbNo.viewer.s === 403 && tbNo.staff.s === 403 && tbNo.support.s === 403 && tbNo.noImport.s === 403 && tbNo.noImport.j.code === "IMPORT_NOT_ALLOWED" && tbNo.noReason.s === 400 && tbNo.other.s === 404,
      `${show(detail)} | ${Object.entries(tbNo).map(([k, r]) => `${k} ${r.s} ${r.j.code ?? ""}`).join(", ")}`);
    const took = await call("POST", `${TB}/take-back`, { reason: "Made-up: wrong control material loaded", expected_void: 1 }, (EDITOR as any).token);
    const tbStatus = await v1("GET", `/api/v1/labs/${X1}/qc-results/${tb.j.submission_id}`, QK);
    const st = tbStatus.j.results || [];
    const voided = one("SELECT voided_at, void_source, void_reason FROM qc_results WHERE id = ?", tb1?.run_id);
    const resend = await post(X1, QK, [res("TB-1", 140.5, 90, { test: "Sodium", lot: "N-1" })]);
    const twice = await call("POST", `${TB}/take-back`, { reason: "Again" }, (EDITOR as any).token);
    check("11b. taken back: the plain run is voided as an import's undo is, the one with a corrective action stays, the waiting result is withdrawn; the status says so; a resend of the id answers taken_back; twice 409",
      took.s === 200 && took.j.voided === 1 && took.j.waiting_withdrawn === 1 && took.j.stays.length === 1 && !!voided?.voided_at && voided.void_source === "import_undo" && /taken back/.test(voided.void_reason)
        && st[0]?.status === "taken_back" && st[1]?.status === "stored" && st[2]?.status === "taken_back" && tbStatus.j.taken_back_at && tbStatus.j.counts.taken_back === 2
        && resend.j.results?.[0]?.status === "taken_back" && resend.j.counts.sent_before === 1 && twice.s === 409, `${show(took)} | ${show(tbStatus)} | ${show(resend)}`);

    // ── 12. Dropped after 30 days ──
    const old = await post(X1, QK, [res("OLD-1", 99, 95, { test: "NEVER-MATCHED" })]);
    sqlite.prepare("UPDATE qc_api_results SET received_at = ? WHERE sender_id = 'OLD-1'").run(new Date(Date.now() - 31 * 86400000).toISOString());
    const wl12 = await call("GET", `/api/labs/${X1}/qc/api-results/waiting`, undefined, (EDITOR as any).token);
    const oldStatus = await v1("GET", `/api/v1/labs/${X1}/qc-results?result_id=OLD-1`, QK);
    const dropAudit = one("SELECT user_id, after_json FROM audit_log WHERE entity_type = 'qc_api_results.dropped' ORDER BY id DESC LIMIT 1");
    check("12. a result still waiting after 30 days is dropped: gone from the list into its dropped section, the status reads dropped with why, one audit row (no person)",
      old.j.results?.[0]?.status === "waiting" && !wl12.j.rows.some((r: any) => r.result_id === "OLD-1") && wl12.j.dropped.some((d: any) => d.result_id === "OLD-1")
        && oldStatus.j.result?.status === "dropped" && /30 days/.test(oldStatus.j.result?.reason) && dropAudit?.user_id === 0 && JSON.parse(dropAudit.after_json).count === 1, `${show(wl12)} | ${show(oldStatus)}`);

    // ── 13. Who, in the app ──
    await post(X1, QK, [res("WHO-1", 99, 96, { test: "WHO-TEST" })]);
    const W = `/api/labs/${X1}/qc/api-results`;
    const who = {
      viewerList: await call("GET", `${W}/waiting`, undefined, (VIEWER as any).token), viewerMatch: await call("POST", `${W}/match`, { choices: [] }, (VIEWER as any).token),
      staffList: await call("GET", `${W}/waiting`, undefined, (STAFF as any).token), staffMatch: await call("POST", `${W}/match`, { choices: [] }, (STAFF as any).token),
      otherList: await call("GET", `${W}/waiting`, undefined, (OWNER2 as any).token), supportList: await call("GET", `${W}/waiting`, undefined, (SUPPORT2 as any).token),
      supportMatch: await call("POST", `${W}/match`, { choices: [] }, (SUPPORT2 as any).token), noImport: await call("POST", `${W}/match`, { choices: [] }, (NOIMPORT as any).token),
      viewerSubs: await call("GET", `/api/labs/${X1}/qc/api-submissions`, undefined, (VIEWER as any).token), staffSubs: await call("GET", `/api/labs/${X1}/qc/api-submissions`, undefined, (STAFF as any).token),
    };
    check("13a. the waiting list and matching are the lab's VeritaQC editors': view-only 403, a Staff login 403, another customer's owner 403; Veritas support reads it (can_match false) and can't match (403); a seat with B24's import off can't match (403 IMPORT_NOT_ALLOWED)",
      who.viewerList.s === 403 && who.viewerMatch.s === 403 && who.staffList.s === 403 && who.staffMatch.s === 403 && who.otherList.s === 403
        && who.supportList.s === 200 && who.supportList.j.can_match === false && who.supportMatch.s === 403 && who.noImport.s === 403 && who.noImport.j.code === "IMPORT_NOT_ALLOWED",
      Object.entries(who).map(([k, r]) => `${k} ${r.s} ${r.j.code ?? ""}`).join(", "));
    check("13b. the submissions on file follow VeritaQC's read rule: a view-only seat reads them; a Staff login is refused (403 STAFF_OWN_ONLY)",
      who.viewerSubs.s === 200 && who.viewerSubs.j.submissions.length > 3 && who.staffSubs.s === 403 && who.staffSubs.j.code === "STAFF_OWN_ONLY", `${show(who.viewerSubs)} | ${show(who.staffSubs)}`);
    check("13c. B24: matching and taking back are the import function (FUNCTION_ROUTES_NAMED); the API send itself is outside the switches (a key is no seat)",
      routeFunction("/api/labs/:labId/qc/api-results/match", "POST") === "import" && routeFunction("/api/labs/:labId/qc/api-submissions/:id/take-back", "POST") === "import"
        && routeFunction("/api/v1/labs/:id/qc-results", "POST") === null);

    // ── 14. Status ──
    nextMinute();
    const QK2: string = (await make(OWNER, ORG1, { name: "Second QC system", kind: "qc_results" })).j.key;
    const sOwn = await v1("GET", `/api/v1/labs/${X1}/qc-results/${first.j.submission_id}`, QK);
    const sOther = await v1("GET", `/api/v1/labs/${X1}/qc-results/${first.j.submission_id}`, QK2);
    const rOther = await v1("GET", `/api/v1/labs/${X1}/qc-results?result_id=CHEM1-0001`, QK2);
    const otherDup = await post(X1, QK2, [res("CHEM1-0001", 107, 0, { result_time: time0001 })]);
    const od = otherDup.j.results?.[0];
    check("14b. another key of the organization sending an id this lab already holds gets a duplicate that names no submission, run or other key",
      otherDup.s === 200 && od?.status === "duplicate" && /another of your organization's systems/.test(od?.reason) && !/#|submission|run \d|Chemistry middleware/.test(od?.reason) && od?.run_id === null, show(otherDup));
    const sNone = await v1("GET", `/api/v1/labs/${X1}/qc-results?result_id=NOT-SENT`, QK), sNoParam = await v1("GET", `/api/v1/labs/${X1}/qc-results`, QK);
    const put405 = await v1("PUT", `/api/v1/labs/${X1}/qc-results`, QK, { results: [] });
    check("14. status by submission and by result_id reads this key's own sends as they stand now; another QC key of the organization gets 404; unknown 404; no result_id 400; PUT 405",
      sOwn.s === 200 && sOwn.j.results.length === 2 && sOwn.j.results[0].needs_corrective_action === false && sOther.s === 404 && rOther.s === 404 && sNone.s === 404
        && sNoParam.s === 400 && put405.s === 405 && /POST/.test(put405.h.get("allow") || ""), [sOwn, sOther, rOther, sNone, sNoParam, put405].map(show).join(" | "));

    // ── 15. Revoked, expired, rate limit ──
    nextMinute();
    const rk = await make(OWNER, ORG1, { name: "Busy QC system", kind: "qc_results" });
    const KR: string = rk.j.key;
    let firstRefused = 0;
    for (let i = 1; i <= API_RATE_LIMIT_PER_MINUTE; i++) { const r = await v1("GET", `/api/v1/labs/${X1}/qc-results?result_id=RATE-${i}`, KR); if (r.s !== 404 && !firstRefused) firstRefused = i; }
    const over = await post(X1, KR, [res("RATE-POST", 100, 30)]);
    check(`15a. ${API_RATE_LIMIT_PER_MINUTE} requests in a minute pass; the next (a send) answers 429 RATE_LIMITED with Retry-After and stores nothing`,
      firstRefused === 0 && over.s === 429 && over.j.code === "RATE_LIMITED" && Number(over.h.get("retry-after")) >= 1 && !one("SELECT 1 FROM qc_api_results WHERE sender_id = 'RATE-POST'"), `${firstRefused} ${show(over)}`);
    nextMinute();
    const revoke = await call("POST", `/api/organizations/${ORG1}/api-keys/${rk.j.api_key.id}/revoke`, { typedName: OWNER.name, password: PW }, (OWNER as any).token);
    const afterRevoke = await post(X1, KR, [res("REVOKED-1", 100, 30)], "203.0.113.71");
    sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", one("SELECT id FROM api_keys WHERE name = 'Second QC system'").id);
    const expired = await post(X1, QK2, [res("EXPIRED-1", 100, 30)], "203.0.113.72");
    check("15b. a revoked QC key answers 401 API_KEY_REVOKED and an expired one 401 API_KEY_EXPIRED; nothing stored",
      revoke.s === 200 && afterRevoke.s === 401 && afterRevoke.j.code === "API_KEY_REVOKED" && expired.s === 401 && expired.j.code === "API_KEY_EXPIRED"
        && !one("SELECT 1 FROM qc_api_results WHERE sender_id IN ('REVOKED-1', 'EXPIRED-1')"), `${show(afterRevoke)} | ${show(expired)}`);

    // ── 16. Records ──
    const subAudit = one("SELECT user_id, owner_user_id, module, action, entity_label, after_json FROM audit_log WHERE entity_type = 'qc_api_submission' AND entity_id = ?", String(first.j.submission_id));
    const after16 = subAudit ? JSON.parse(subAudit.after_json) : {};
    const uses = sqlite.prepare("SELECT method, route, status, lab_id FROM api_key_uses WHERE api_key_id = ? ORDER BY id").all(qkRow.id) as any[];
    const dbText = JSON.stringify(sqlite.prepare("SELECT * FROM qc_api_submissions").all()) + JSON.stringify(sqlite.prepare("SELECT * FROM audit_log WHERE module = 'veritaqc'").all());
    check("16a. each submission is on the lab's audit log under the key's name (no person: user 0), with its stored, waiting and refused counts; never the key",
      subAudit?.user_id === 0 && subAudit.owner_user_id === OWNER.id && subAudit.module === "veritaqc" && /key "Chemistry middleware": 2 stored, 0 waiting to be matched, 0 refused/.test(subAudit.entity_label)
        && after16.lab_id === X1 && after16.api_key?.name === "Chemistry middleware" && after16.stored === 2 && !dbText.includes(QK), JSON.stringify(subAudit));
    const matchAudit = one("SELECT user_id, after_json FROM audit_log WHERE entity_type = 'qc_api_results.match' ORDER BY id LIMIT 1");
    const tbAudit = one("SELECT user_id, after_json FROM audit_log WHERE entity_type = 'qc_api_submission.take_back' ORDER BY id DESC LIMIT 1");
    check("16b. every request is on the key's use log (POST and GET, route, lab, answer); matching and taking back write audit rows under the person who did it",
      uses.some((u) => u.method === "POST" && u.route === "/api/v1/labs/:id/qc-results" && u.status === 200 && u.lab_id === X1) && uses.some((u) => u.method === "GET" && u.status === 200)
        && uses.some((u) => u.status === 404 && u.lab_id === null) && !!one("SELECT last_used_at FROM api_keys WHERE id = ?", qkRow.id)?.last_used_at
        && matchAudit?.user_id === EDITOR.id && JSON.parse(matchAudit.after_json).stored === 2 && tbAudit?.user_id === EDITOR.id && JSON.parse(tbAudit.after_json).voided === 1,
      JSON.stringify(uses.slice(0, 4)));

    // ── 17. Documentation, export and purge ──
    const missingDoc: string[] = [];
    const docAnswers: any[] = [first.j, sOwn.j, afterCa.j];
    API_QC_ENDPOINTS.forEach((e, i) => { for (const f of e.answer) if (!(f.name in docAnswers[i])) missingDoc.push(`${e.path} ${f.name}`); });
    for (const r of [...first.j.results, ...sOwn.j.results, afterCa.j.result]) for (const f of API_QC_RESULT_ANSWER_FIELDS) if (!(f.name in r)) missingDoc.push(`result ${f.name}`);
    const DASH = new RegExp("[\\u2013\\u2014]");
    check("17a. every documented field of the three QC endpoints and of each result is in the live answers; the documentation has no dashes",
      missingDoc.length === 0 && API_QC_ENDPOINTS.length === 3 && !DASH.test(JSON.stringify(API_QC_ENDPOINTS)), missingDoc.join(", "));
    check("17b. export: both new tables are the lab's VeritaQC records; the customer purge deletes them",
      EXPORT_TABLES.qc_api_submissions?.scope.kind === "lab" && EXPORT_TABLES.qc_api_results?.scope.kind === "lab" && purgeRule("qc_api_submissions")?.kind === "delete" && purgeRule("qc_api_results")?.kind === "delete");
    const planned: any = planCustomerPurge(sqlite, { organizationId: ORG1 });
    check("17c. the organization's customer purge plans every submission and result of its labs",
      !!planned.plan && planned.plan.rowsByTable.qc_api_submissions === n("SELECT COUNT(*) AS n FROM qc_api_submissions WHERE lab_id IN (?, ?, ?)", X1, X2, XE)
        && planned.plan.rowsByTable.qc_api_results === n("SELECT COUNT(*) AS n FROM qc_api_results WHERE lab_id IN (?, ?, ?)", X1, X2, XE), JSON.stringify(planned.plan?.rowsByTable ? { s: planned.plan.rowsByTable.qc_api_submissions, r: planned.plan.rowsByTable.qc_api_results } : planned).slice(0, 300));
    nextMinute();
    const ek = await make(OWNER, ORG1, { name: "Empty lab QC", kind: "qc_results", labScope: "chosen", labIds: [XE] });
    const ePost = await post(XE, ek.j.key, [res("EMPTY-1", 100, 0, { result_time: new Date(Date.now() + 86400000).toISOString() })]);
    const beforePurge = n("SELECT COUNT(*) AS n FROM qc_api_results WHERE lab_id = ?", XE) + n("SELECT COUNT(*) AS n FROM qc_api_submissions WHERE lab_id = ?", XE);
    const purged = await call("POST", "/api/admin/purge-orphan-lab", { secret: ADMIN, labId: XE, confirm: true });
    const afterPurge = n("SELECT COUNT(*) AS n FROM qc_api_results WHERE lab_id = ?", XE) + n("SELECT COUNT(*) AS n FROM qc_api_submissions WHERE lab_id = ?", XE);
    check("17d. the orphan-lab purge takes the lab's submissions and results", ePost.j.counts?.refused === 1 && beforePurge === 2 && purged.s === 200 && afterPurge === 0, `${show(ePost)} | ${beforePurge} | ${show(purged)} | ${afterPurge}`);
    // ── 18. A result with no analyzer is the run it copies (security review 1) ──
    nextMinute();
    const noInst = (id: string, value: number, at: number, extra: Record<string, unknown> = {}) =>
      res(id, value, 0, { test: "Sodium", lot: "N-1", instrument: undefined, result_time: new Date(at).toISOString(), ...extra });
    const typedAt = async (value: number, at: number) => {
      const wc = wallClock(at, "America/New_York");
      return call("POST", `/api/labs/${X1}/qc/results`, { control_lot_id: N1, result_value: value, result_date: wc.date, run_time: wc.time.slice(0, 5), map_instrument_id: A }, (OWNER as any).token);
    };
    const tA = Date.now() - 130 * 60_000, tB = Date.now() - 140 * 60_000, tC = Date.now() - 150 * 60_000, tD = Date.now() - 160 * 60_000, tE = Date.now() - 170 * 60_000;
    const runs18 = runs();
    const twiceA = await post(X1, QK, [noInst("NOI-A", 141.1, tA)]), twiceB = await post(X1, QK, [noInst("NOI-B", 141.1, tA)]);
    check("18a. the same result sent twice under two ids with no analyzer: the first is stored, the second is already on file; one run",
      twiceA.j.results?.[0]?.status === "stored" && twiceB.j.results?.[0]?.status === "duplicate" && /^Already on file/.test(twiceB.j.results?.[0]?.reason) && runs() === runs18 + 1,
      `${show(twiceA)} | ${show(twiceB)}`);
    const typedB = await typedAt(139.2, tB);
    const copyB = await post(X1, QK, [noInst("NOI-C", 139.2, tB)]);
    const inOne = await post(X1, QK, [res("NOI-E", 141.7, 0, { test: "Sodium", lot: "N-1", result_time: new Date(tC).toISOString() }), noInst("NOI-F", 141.7, tC)]);
    check("18b. an API copy with no analyzer of a run typed with one is already on file; with and without an analyzer twice in one request, the second is a duplicate",
      typedB.s === 200 && copyB.j.results?.[0]?.status === "duplicate" && inOne.j.results?.[0]?.status === "stored" && inOne.j.results?.[1]?.status === "duplicate"
        && /results\[0\] of this request/.test(inOne.j.results?.[1]?.reason) && runs() === runs18 + 3, `${show(copyB)} | ${show(inOne)}`);
    const heldD = await post(X1, QK, [noInst("NOI-D", 138.8, tD, { test: "NA-DUP2" })]);
    await typedAt(138.8, tD);
    const runsD = runs();
    const matchD = await call("POST", `/api/labs/${X1}/qc/api-results/match`, { choices: [{ kind: "analyte", text: "NA-DUP2", context_key: "", target: "Sodium" }] }, (EDITOR as any).token);
    const statusD = await v1("GET", `/api/v1/labs/${X1}/qc-results?result_id=NOI-D`, QK);
    check("18c. the matching path too: a waiting result with no analyzer whose run was typed meanwhile is settled as a duplicate when matched, not stored",
      heldD.j.results?.[0]?.status === "waiting" && matchD.s === 200 && statusD.j.result?.status === "duplicate" && statusD.j.result?.run_id === null && runs() === runsD, `${show(matchD)} | ${show(statusD)}`);
    const voidMe = await typedAt(140.9, tE);
    await call("POST", `/api/labs/${X1}/qc/results/${voidMe.j.result_id}/void`, { reason: "Made-up staff note: wrong cup" }, (EDITOR as any).token);
    const copyVoided = await post(X1, QK, [res("NOI-G", 140.9, 0, { test: "Sodium", lot: "N-1", result_time: new Date(tE).toISOString() })]);
    const rg = copyVoided.j.results?.[0];
    check("18d. a copy of a run a person voided is already on file, and the answer carries neither the person's void reason nor the run's number",
      rg?.status === "duplicate" && !/staff note|wrong cup|voided|#/.test(rg?.reason) && !String(rg?.reason).includes(String(voidMe.j.result_id)), show(copyVoided));

    // ── 19. Waiting results of a key that can no longer send are dropped (security review 2) ──
    nextMinute();
    const k19 = await make(OWNER, ORG1, { name: "Revoked QC system", kind: "qc_results" });
    const w19 = await post(X1, k19.j.key, [res("REV-1", 99.4, 175, { test: "REV-TEST" })]);
    const rv19 = await call("POST", `/api/organizations/${ORG1}/api-keys/${k19.j.api_key.id}/revoke`, { typedName: OWNER.name, password: PW }, (OWNER as any).token);
    const revRow = one("SELECT status, reason, qc_result_id FROM qc_api_results WHERE sender_id = 'REV-1'");
    const m19 = await call("POST", `/api/labs/${X1}/qc/api-results/match`, { choices: [{ kind: "analyte", text: "REV-TEST", context_key: `i:${A}`, target: "Glucose" }] }, (EDITOR as any).token);
    const revAfter = one("SELECT status, qc_result_id FROM qc_api_results WHERE sender_id = 'REV-1'");
    const revAudit = one("SELECT after_json FROM audit_log WHERE entity_type = 'qc_api_results.dropped' AND after_json LIKE '%key_revoked%' ORDER BY id DESC LIMIT 1");
    check("19a. revoking a key drops its waiting results with why (one VeritaQC audit row); matching the same name afterwards stores nothing from it",
      w19.j.results?.[0]?.status === "waiting" && rv19.s === 200 && revRow?.status === "dropped" && /key that sent it was revoked/.test(revRow?.reason) && m19.s === 200
        && revAfter?.status === "dropped" && revAfter?.qc_result_id === null && JSON.parse(revAudit?.after_json || "{}").count === 1, `${JSON.stringify(revRow)} | ${show(m19)}`);
    const k20 = await make(OWNER, ORG1, { name: "Moved QC system", kind: "qc_results", labScope: "chosen", labIds: [X2] });
    const w20 = await post(X2, k20.j.key, [res("REACH-W", 99, 176, { test: "ANYTHING" })]);
    sqlite.prepare("DELETE FROM api_key_labs WHERE api_key_id = ? AND lab_id = ?").run(k20.j.api_key.id, X2);
    const wl20 = await call("GET", `/api/labs/${X2}/qc/api-results/waiting`, undefined, (OWNER as any).token);
    const k21 = await make(OWNER, ORG1, { name: "Expiring QC system", kind: "qc_results" });
    const w21 = await post(X1, k21.j.key, [res("EXP-W", 99.2, 177, { test: "EXP-TEST" })]);
    sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run("2026-01-01T00:00:00.000Z", k21.j.api_key.id);
    const wl21 = await call("GET", `/api/labs/${X1}/qc/api-results/waiting`, undefined, (EDITOR as any).token);
    const reachDropped = (wl20.j.dropped || []).find((d: any) => d.result_id === "REACH-W"), expDropped = (wl21.j.dropped || []).find((d: any) => d.result_id === "EXP-W");
    check("19b. a key that no longer reaches the lab, or has expired: its waiting results leave the list as dropped, the reason saying why",
      w20.j.results?.[0]?.status === "waiting" && !wl20.j.rows.some((r: any) => r.result_id === "REACH-W") && /no longer reaches this laboratory/.test(reachDropped?.reason)
        && w21.j.results?.[0]?.status === "waiting" && !wl21.j.rows.some((r: any) => r.result_id === "EXP-W") && /has expired/.test(expDropped?.reason), `${show(wl20)} | ${JSON.stringify(expDropped)}`);

    // ── 20. Results a minute, resends, and the 90 days (security review 3) ──
    nextMinute();
    const budgetKey = async (name: string) => (await make(OWNER, ORG1, { name, kind: "qc_results", labScope: "chosen", labIds: [X2] })).j.key as string;
    const KB = await budgetKey("Budget QC A"), KC = await budgetKey("Budget QC B"), KD = await budgetKey("Budget QC C");
    const noLot = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => ({ result_id: `${prefix}-${i}`, test: "Glucose", level: "Level 1", value: 100, result_time: ago(10) }));
    const b1 = await post(X2, KB, noLot("BA", 500)), b2 = await post(X2, KB, noLot("BB", 500)), b3 = await post(X2, KB, noLot("BC", 1));
    const c1 = await post(X2, KC, noLot("CA", 500)), c2 = await post(X2, KC, noLot("CB", 500)), d1 = await post(X2, KD, noLot("DA", 1));
    check("20a. results are counted a minute: one key sends 1,000 (two of 500), the next result answers 429 with Retry-After; the organization's keys share 2,000, and a third key then gets 429 too; nothing stored from a refused request",
      b1.s === 200 && b2.s === 200 && b3.s === 429 && b3.j.code === "RATE_LIMITED" && /1,000 results a minute/.test(b3.j.error) && Number(b3.h.get("retry-after")) >= 1
        && c1.s === 200 && c2.s === 200 && d1.s === 429 && /organization/.test(d1.j.error) && !one("SELECT 1 FROM qc_api_results WHERE sender_id IN ('BC-0', 'DA-0')"),
      [b1, b2, b3, c1, c2, d1].map((r) => `${r.s} ${r.j.code ?? ""}`).join(", "));
    nextMinute();
    const rs1 = await post(X1, QK, [res("RSD-1", 100.2, 0, { result_time: "not a time" })]);
    const rs2 = await post(X1, QK, [res("RSD-1", 100.2, 0, { result_time: "not a time" })]);
    const rsRows = n("SELECT COUNT(*) AS n FROM qc_api_results WHERE sender_id = 'RSD-1'");
    const rs3 = await post(X1, QK, [res("RSD-1", 100.2, 185)]);
    check("20b. a refused result sent again unchanged is answered again and writes no row (its row counts the resend); corrected under the same id it is judged and stored",
      rs1.j.results?.[0]?.status === "refused" && rs2.j.results?.[0]?.status === "refused" && rs2.j.counts.sent_before === 1 && rsRows === 1
        && one("SELECT resent_count FROM qc_api_results WHERE sender_id = 'RSD-1' AND status = 'refused'")?.resent_count === 1
        && rs3.j.results?.[0]?.status === "stored" && n("SELECT COUNT(*) AS n FROM qc_api_results WHERE sender_id = 'RSD-1'") === 2, `${show(rs2)} | ${show(rs3)}`);
    const old91 = new Date(Date.now() - 91 * 86400000).toISOString();
    sqlite.prepare("UPDATE qc_api_results SET received_at = ?, settled_at = NULL WHERE sender_id IN ('BAD-VALUE', 'NOI-B', 'EDGE-0')").run(old91);
    const pruned = pruneSettledAnswers(sqlite, new Date(Date.now()), true);
    check("20c. after 90 days the answers that stored nothing go (a refused and a duplicate); a stored result's row stays as long as its run",
      pruned >= 2 && !one("SELECT 1 FROM qc_api_results WHERE sender_id IN ('BAD-VALUE', 'NOI-B')") && !!one("SELECT 1 FROM qc_api_results WHERE sender_id = 'EDGE-0' AND status = 'stored'"), String(pruned));

    // ── 21. /api/v1's own body parser (security review 5) ──
    nextMinute();
    const bigV1 = await v1("POST", `/api/v1/labs/${X1}/qc-results`, QK, undefined, { raw: JSON.stringify({ results: [res("BIG-2", 100, 30)] }) + " ".repeat(600 * 1024) });
    const notParsed = await v1("POST", `/api/v1/labs/${X1}/qc-results`, QK, undefined, { raw: '{"results": [ not json' });
    const otherRoute = await parse(await fetch(`${base}/api/labs/${X1}/qc/results`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${(OWNER as any).token}` }, body: JSON.stringify({ comment: "x" }) + " ".repeat(600 * 1024) }));
    check("21. a 600 KB body to /api/v1 is 413 BODY_TOO_LARGE from the API's own parser, a body that isn't JSON 400 BAD_REQUEST in the API's shape; the same 600 KB to another route is read (its own 400), so the app keeps its 5 MB limit",
      bigV1.s === 413 && bigV1.j.code === "BODY_TOO_LARGE" && notParsed.s === 400 && notParsed.j.code === "BAD_REQUEST" && otherRoute.s === 400 && /required/.test(otherRoute.j.error || "")
        && !one("SELECT 1 FROM qc_api_results WHERE sender_id = 'BIG-2'"), [bigV1, notParsed, otherRoute].map(show).join(" | "));
  } finally {
    server.close();
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll checks passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
