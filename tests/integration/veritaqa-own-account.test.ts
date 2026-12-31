// tests/integration/veritaqa-own-account.test.ts
//
// In a laboratory, VeritaQA shows account-wide rows (lab_id NULL) only from that laboratory's owner or the account the person
// holds their seat in that laboratory under; a person's own account never shows in a laboratory it doesn't own just because it
// is theirs (Michael 2026-12-31, "build the VeritaQA display fix"; server/veritaqaPi.ts accountsShownInLab). Found on production
// 2026-12-31: an admin of another owner's laboratory saw their own account's 21 indicators there, marked "Account-wide, not
// assigned to a laboratory", because makeLabView put the person's own account into every laboratory's view. Made-up people and
// numbers on a scratch database, through the real routes. It checks:
//   1. MIKE's account owns two laboratories and holds account-wide indicators, entries and a plan. As an admin of OWNER's lab A,
//      none of it is in A: departments, metrics, entries (both years), dashboard, plan, the laboratory report and one indicator's
//      PDF; an entry can't be written to one of them through A.
//   2. In MIKE's own laboratories all of it still shows, and the account view (/api/pi, no laboratory) is unchanged.
//   3. OWNER's account-wide rows still show in A: to MIKE (an admin, who may assign them), to a writer seat under OWNER, and to a
//      seat under OWNER without VeritaQA edit (the account their seat in A is under).
//   4. A Staff login and a view-only seat in A are refused, as before.
//   5. A member of A with no seat, whose own account owns no laboratory, doesn't see their own account-wide rows in A.
//   6. A writer seat with no lab counts only when its owner OWNS the laboratory (Michael 2026-12-31, option 1 on #2119): an
//      older or newer one under MIKE, who is only a member of A, shows none of MIKE's rows in A; an older one under OWNER, with
//      no VeritaQA edit, still shows OWNER's. A writer seat whose lab is A, held under MIKE, counts; assigning MIKE's indicator
//      to A from it is still refused as another account's.
//   7. Nothing stored changes.
// Run: npm run test:veritaqa-own-account
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

async function main() {
  const { inspectionWorld } = await import("./inspectionFixture");
  const w = await inspectionWorld("qaown");
  const { sqlite, call, check, seed, member, login, provision, one, all, now, A, B, OWNER, EDITOR, SCAN_ONLY, VIEWER, STAFF } = w;
  const PI = (lab: number) => `/api/labs/${lab}/veritaqa/pi`;

  // ── The made-up world ──
  // MIKE owns M1 and M2, so his rows stay account-wide; he is an admin of OWNER's lab A, as on production.
  const MIKE = await login("mike", "Mo Account");
  const M1 = await provision(MIKE, "Made-up Mike One");
  const M2 = Number(sqlite.prepare("INSERT INTO labs (lab_name, owner_user_id, plan, subscription_status, subscription_expires_at, created_at, updated_at) SELECT 'Made-up Mike Two', owner_user_id, plan, subscription_status, subscription_expires_at, ?, ? FROM labs WHERE id = ?").run(now, now, M1).lastInsertRowid);
  member(M2, MIKE, "owner");
  member(A, MIKE, "admin");
  // Created before the core quality set existed, so opening VeritaQA adds nothing to any of them.
  sqlite.prepare("UPDATE labs SET plan = 'hospital', subscription_status = 'active', subscription_expires_at = '2099-12-31', is_demo = 0, created_at = '2026-11-01T00:00:00.000Z' WHERE id IN (?, ?, ?, ?)").run(A, B, M1, M2);

  const wideRows = (account: number, tag: string) => {
    const dept = seed("pi_departments", { account_id: account, lab_id: null, name: `Made-up ${tag} Chemistry`, sort_order: 0, active: 1, created_at: now });
    const metric = (name: string, sort: number) => seed("pi_metrics", { department_id: dept, account_id: account, lab_id: null, name, unit: "%", direction: "lower_is_better", benchmark_green: 2, benchmark_yellow: 3, sort_order: sort, active: 1, created_at: now });
    const m1 = metric(`${tag} hemolyzed specimens`, 0), m2 = metric(`${tag} redraws`, 1);
    const entry = (m: number, year: number, month: number, value: number) => seed("pi_entries", { metric_id: m, account_id: account, lab_id: null, year, month, value, volume: 400, created_at: now, updated_at: now });
    const entries = [entry(m1, 2025, 6, 2.1), entry(m1, 2026, 1, 1.5), entry(m1, 2026, 2, 3.5), entry(m2, 2026, 3, 0.8)];
    return { dept, metrics: [m1, m2], entries };
  };
  const mike = wideRows(MIKE.id, "Mike");
  const mikePlan = seed("pi_plan", { account_id: MIKE.id, lab_id: null, title: "Mike's account-wide plan", effective_year: 2026, status: "active", program_scope: "Every department", created_at: now, updated_at: now });
  const owner = wideRows(OWNER.id, "Owner"); // OWNER owns A and B: account-wide, and no account-wide plan
  // Lab A's own rows.
  const aDept = seed("pi_departments", { account_id: OWNER.id, lab_id: A, name: "Made-up Lab A Hematology", sort_order: 1, active: 1, created_at: now });
  const aMetric = seed("pi_metrics", { department_id: aDept, account_id: OWNER.id, lab_id: A, name: "Lab A clotted specimens", unit: "%", direction: "lower_is_better", benchmark_green: 1, sort_order: 0, active: 1, created_at: now });
  seed("pi_entries", { metric_id: aMetric, account_id: OWNER.id, lab_id: A, year: 2026, month: 1, value: 0.7, volume: 900, created_at: now, updated_at: now });
  // A member of A with no seat whose own account owns no laboratory, with account-wide rows of their own.
  const PLAIN = await login("plain", "Pat Plain"); member(A, PLAIN);
  const plain = wideRows(PLAIN.id, "Plain");
  // Members of A holding a seat with no lab under MIKE: one older than OLDER_SEAT_BEFORE, one newer.
  const OLDSEAT = await login("oldseat", "Olga Oldseat"); member(A, OLDSEAT);
  const NEWSEAT = await login("newseat", "Ned Newseat"); member(A, NEWSEAT);
  const lablessSeat = (owner: number, u: any, at: string, n: number, perms: any = { mode: "edit_all" }) => seed("user_seats", { owner_user_id: owner, seat_email: u.email, seat_user_id: u.id, invited_at: at, accepted_at: at, status: "active", permissions: JSON.stringify(perms), invite_token: `qaown-labless-${n}-${Date.now()}`, lab_id: null, seat_type: "active" });
  lablessSeat(MIKE.id, OLDSEAT, "2026-03-01T00:00:00.000Z", 1);
  lablessSeat(MIKE.id, NEWSEAT, now, 2);
  // An older writer seat with no lab under OWNER, who owns A, that can't edit VeritaQA: OWNER's rows reach it by its seat alone.
  const OWNERSEAT = await login("ownerseat", "Opal Ownerseat"); member(A, OWNERSEAT);
  lablessSeat(OWNER.id, OWNERSEAT, "2026-03-01T00:00:00.000Z", 3, { mode: "view_all" });
  // A writer seat whose lab is A but held under MIKE (as a seat kept under an earlier owner would be).
  const HELDUNDER = await login("heldunder", "Hal Heldunder"); member(A, HELDUNDER);
  w.seat(MIKE.id, HELDUNDER, A);

  const snapshot = () => JSON.stringify(["pi_departments", "pi_metrics", "pi_entries", "pi_plan", "pi_plan_priority", "pi_plan_review"].map((t) => all(`SELECT * FROM ${t} ORDER BY id`)));
  const stored = snapshot();

  // Everything one person reads in one laboratory, and which accounts' account-wide rows are in it.
  const read = async (who: any, lab: number) => {
    const g = (p: string) => call(who, "GET", PI(lab) + p);
    const r = { depts: await g("/departments"), metrics: await g("/metrics?department_id=all"), e25: await g("/entries?year=2025&department_id=all"), e26: await g("/entries?year=2026&department_id=all"), dash: await g("/dashboard?year=2026&department_id=all"), plan: await g("/plan"), report: await g("/report?period=year&year=2026") };
    const statuses = Object.values(r).map((x) => x.s);
    const list = (x: any) => (Array.isArray(x) ? x : []);
    const metricRows = list(r.metrics.j), dashRows = list(r.dash.j?.metrics).map((x: any) => x.metric);
    const metricAccount = new Map<number, number | null>(metricRows.map((m: any) => [Number(m.id), m.lab_id == null ? Number(m.account_id) : null]));
    const wideOf = (rows: any[]) => [...new Set(rows.filter((x: any) => x.lab_id == null).map((x: any) => Number(x.account_id)))].sort((a, b) => a - b);
    const entries = [...list(r.e25.j), ...list(r.e26.j)];
    const reportIds = (r.report.j?.sections ?? []).flatMap((s: any) => s.departments.flatMap((d: any) => d.rows.map((row: any) => Number(row.metric_id))));
    return {
      statuses, ok: statuses.every((s) => s === 200),
      depts: wideOf(list(r.depts.j)), metrics: wideOf(metricRows), dash: wideOf(dashRows), entries: wideOf(entries),
      entryIds: entries.map((e: any) => Number(e.id)), metricIds: metricRows.map((m: any) => Number(m.id)), dashIds: dashRows.map((m: any) => Number(m.id)),
      labMetrics: metricRows.filter((m: any) => m.lab_id != null).map((m: any) => Number(m.id)),
      planIds: [r.plan.j?.plan?.id, ...(r.plan.j?.plans ?? []).map((p: any) => p.id)].filter((x) => x != null).map(Number),
      reportIds, metricAccount,
    };
  };
  const has = (xs: number[], ys: number[]) => ys.every((y) => xs.includes(y));
  const none = (xs: number[], ys: number[]) => !ys.some((y) => xs.includes(y));
  const show = (r: any) => JSON.stringify({ statuses: r.statuses, depts: r.depts, metrics: r.metrics, entries: r.entries, dash: r.dash, plans: r.planIds });

  try {
    // 1. MIKE in another owner's laboratory.
    const mikeInA = await read(MIKE, A);
    check("1. MIKE, an admin of A, reads A", mikeInA.ok && has(mikeInA.labMetrics, [aMetric]), show(mikeInA));
    check("1. none of MIKE's own account-wide departments, indicators or entries is in A",
      !mikeInA.depts.includes(MIKE.id) && !mikeInA.metrics.includes(MIKE.id) && !mikeInA.entries.includes(MIKE.id) && none(mikeInA.metricIds, mike.metrics) && none(mikeInA.entryIds, mike.entries), show(mikeInA));
    check("1. ... nor on A's dashboard", !mikeInA.dash.includes(MIKE.id) && none(mikeInA.dashIds, mike.metrics), show(mikeInA));
    check("1. ... nor is MIKE's account-wide plan A's plan", !mikeInA.planIds.includes(mikePlan), show(mikeInA));
    check("1. ... nor in A's laboratory report", none(mikeInA.reportIds, mike.metrics) && has(mikeInA.reportIds, [aMetric]), JSON.stringify(mikeInA.reportIds));
    const pdfThroughA = await call(MIKE, "POST", `${PI(A)}/metrics/${mike.metrics[0]}/report?year=2026`, {});
    check("1. one of MIKE's indicators can't be printed through A", pdfThroughA.s === 404, `${pdfThroughA.s}`);
    const writeThroughA = await call(MIKE, "POST", `${PI(A)}/entries`, { metric_id: mike.metrics[0], year: 2026, month: 4, value: 1 });
    const assignThroughA = await call(MIKE, "POST", `${PI(A)}/metrics/${mike.metrics[0]}/assign`, { expected_entries: 3 });
    check("1. ... nor written to, nor assigned to A, and nothing was stored", writeThroughA.s === 404 && assignThroughA.s === 404 && snapshot() === stored, `${writeThroughA.s} ${assignThroughA.s}`);

    // 2. MIKE in his own laboratories, and the account view.
    for (const lab of [M1, M2]) {
      const own = await read(MIKE, lab);
      check(`2. in MIKE's own laboratory ${lab === M1 ? "one" : "two"}, all of it shows: departments, indicators, entries, dashboard, plan`,
        own.ok && own.depts.includes(MIKE.id) && has(own.metricIds, mike.metrics) && has(own.entryIds, mike.entries) && has(own.dashIds, mike.metrics) && own.planIds[0] === mikePlan, show(own));
      check(`2. ... and only MIKE's: no other account's account-wide rows`, JSON.stringify(own.metrics) === JSON.stringify([MIKE.id]), show(own));
    }
    const pdfOwn = await call(MIKE, "POST", `${PI(M1)}/metrics/${mike.metrics[0]}/report?year=2026`, {});
    check("2. one of MIKE's indicators prints in his own laboratory", pdfOwn.s === 200 && !!pdfOwn.j?.token, `${pdfOwn.s}`);
    const accountView = await call(MIKE, "GET", "/api/pi/metrics?department_id=all");
    check("2. the account view (/api/pi, no laboratory) still lists MIKE's account-wide indicators", accountView.s === 200 && has(accountView.j.map((m: any) => Number(m.id)), mike.metrics), JSON.stringify(accountView.j?.map?.((m: any) => m.id)));

    // 3. OWNER's account-wide rows in A.
    check("3. MIKE, an admin of A who may assign them, still sees OWNER's account-wide rows in A",
      JSON.stringify(mikeInA.metrics) === JSON.stringify([OWNER.id]) && has(mikeInA.metricIds, owner.metrics) && has(mikeInA.entryIds, owner.entries) && has(mikeInA.dashIds, owner.metrics), show(mikeInA));
    const editorInA = await read(EDITOR, A);
    check("3. a writer seat under OWNER in A sees OWNER's account-wide rows, entries and dashboard", editorInA.ok && JSON.stringify(editorInA.metrics) === JSON.stringify([OWNER.id]) && has(editorInA.metricIds, owner.metrics) && has(editorInA.entryIds, owner.entries) && has(editorInA.dashIds, owner.metrics), show(editorInA));
    const scanInA = await read(SCAN_ONLY, A);
    check("3. a seat under OWNER in A without VeritaQA edit sees them too (the account its seat in A is under)", scanInA.ok && JSON.stringify(scanInA.metrics) === JSON.stringify([OWNER.id]) && has(scanInA.metricIds, owner.metrics), show(scanInA));
    const ownerInA = await read(OWNER, A);
    check("3. the owner sees their own account-wide rows in A, and never MIKE's", ownerInA.ok && JSON.stringify(ownerInA.metrics) === JSON.stringify([OWNER.id]) && none(ownerInA.metricIds, mike.metrics), show(ownerInA));

    // 4. Staff and view-only, as before.
    const staffRead = await call(STAFF, "GET", `${PI(A)}/metrics?department_id=all`), viewRead = await call(VIEWER, "GET", `${PI(A)}/metrics?department_id=all`);
    check("4. a Staff login and a view-only seat in A are refused, as before", staffRead.s === 403 && viewRead.s === 403, `${staffRead.s} ${viewRead.s}`);

    // 5. A member with no seat whose account owns no laboratory.
    const plainInA = await read(PLAIN, A);
    check("5. a member of A with no seat reads A's own indicators and none of their own account-wide ones", plainInA.ok && has(plainInA.labMetrics, [aMetric]) && plainInA.metrics.length === 0 && none(plainInA.metricIds, plain.metrics) && none(plainInA.entryIds, plain.entries) && plainInA.depts.length === 0, show(plainInA));

    // 6. Seats with no lab under MIKE.
    const oldInA = await read(OLDSEAT, A), newInA = await read(NEWSEAT, A);
    check("6. an older writer seat with no lab under MIKE, who is only a member of A: none of MIKE's rows show to it in A", oldInA.ok && has(oldInA.labMetrics, [aMetric]) && oldInA.metrics.length === 0 && none(oldInA.metricIds, mike.metrics) && none(oldInA.entryIds, mike.entries) && none(oldInA.dashIds, mike.metrics) && !oldInA.planIds.includes(mikePlan), show(oldInA));
    check("6. a newer writer seat with no lab under MIKE: none of MIKE's rows show either", newInA.ok && newInA.metrics.length === 0 && none(newInA.metricIds, mike.metrics) && none(newInA.entryIds, mike.entries), show(newInA));
    // It can't edit VeritaQA in A (so OWNER's rows reach it by its seat, not as someone who may assign them); the refusal stores nothing.
    const ownerSeatEdits = (await call(OWNERSEAT, "POST", `${PI(A)}/entries`, { metric_id: aMetric, year: 2026, month: 5, value: 1 })).s;
    const ownerSeatInA = await read(OWNERSEAT, A);
    check("6. an older writer seat with no lab under OWNER, who owns A, without VeritaQA edit: OWNER's rows still show to it in A", ownerSeatEdits === 403 && ownerSeatInA.ok && JSON.stringify(ownerSeatInA.metrics) === JSON.stringify([OWNER.id]) && has(ownerSeatInA.metricIds, owner.metrics) && has(ownerSeatInA.entryIds, owner.entries) && none(ownerSeatInA.metricIds, mike.metrics), `edit ${ownerSeatEdits}; ${show(ownerSeatInA)}`);
    const heldInA = await read(HELDUNDER, A);
    check("6. a writer seat whose lab is A, held under MIKE: MIKE's rows show to that seat in A (the account its seat there is under), beside OWNER's", heldInA.ok && JSON.stringify(heldInA.metrics) === JSON.stringify([MIKE.id, OWNER.id].sort((a, b) => a - b)) && has(heldInA.metricIds, mike.metrics) && has(heldInA.entryIds, mike.entries), show(heldInA));
    const heldAssign = await call(HELDUNDER, "POST", `${PI(A)}/metrics/${mike.metrics[0]}/assign`, { expected_entries: 3 });
    check("6. ... and assigning one of MIKE's to A is still refused as another account's", heldAssign.s === 409 && heldAssign.j?.code === "OTHER_ACCOUNT", `${heldAssign.s} ${heldAssign.j?.code}`);

    // 7. Nothing stored changes.
    check("7. the reads and refusals changed no VeritaQA row", snapshot() === stored);
    check("7. MIKE's rows are still his and still account-wide", one("SELECT COUNT(*) AS n FROM pi_metrics WHERE account_id = ? AND lab_id IS NULL", MIKE.id).n === 2 && one("SELECT COUNT(*) AS n FROM pi_entries WHERE account_id = ? AND lab_id IS NULL", MIKE.id).n === 4);
  } catch (e) {
    console.error(e);
    check("the test ran to the end", false, String(e));
  }
  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
