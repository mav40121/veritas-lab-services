// tests/integration/veritascan-item-changes.test.ts
//
// STANDING integration test for labs seeing our changes to built-in VeritaScan items (B32, owner direction 2026-12-07;
// shared/veritaScanItemChanges.ts, server/veritascanItemChanges.ts, scripts/veritascan-item-changes-check.mts).
//   1. The guard: an item changed with no log entry fails (the old gap: nothing recorded the change); with one it passes; a
//      wrong before or after, a second change under an old entry, a new or removed item, and a malformed entry all fail.
//      The seeded log is the 2026-12-03 reference check, one summary per item.
//   2. Who sees what: a lab created before an entry sees it, a lab created after doesn't, a new lab has nothing; the lab's own
//      calendar day decides. Anyone who reads the lab's VeritaScan reads the list; only raw summaries and wording go out.
//   3. Mark reviewed (one or all): VeritaScan edit only; a view-only reviewer, a Staff login, another lab and Veritas support
//      are refused and nothing is stored; who and when kept; an audit row; a Staff login sees no coworker's name.
//   4. Answers already recorded on an item are never changed.
//   5. Download all records carries the marks; the per-customer delete, the lab reset and the orphan-lab purge take them.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). Run: npm run test:veritascan-item-changes
import fs from "node:fs";
import { createRequire } from "node:module";

process.env.POLICY_STORAGE_ROOT ||= ".tmp-scanchanges-policies";
process.env.EXPORT_ALL_DIR ||= ".tmp-scanchanges-exports";
process.env.CUSTOMER_PURGE_ENABLED = "1";
import { inspectionWorld } from "./inspectionFixture";

const JSZip = createRequire(import.meta.url)("jszip");

async function main() {
  const w = await inspectionWorld("itemchg");
  const { A, B, X, call, check, one, all, sqlite, base } = w;
  const { OWNER, OTHER, EDITOR, SCAN_ONLY, VIEWER, STAFF, ADMIN_A, SUPPORT } = w;
  const { SCAN_ITEMS } = await import("../../client/src/lib/veritaScanData");
  const { SCAN_ITEM_CHANGES, wordingChange } = await import("../../shared/veritaScanItemChanges");
  const { checkScanItemChanges } = await import("../../scripts/veritascan-item-changes-check.mts");
  const { EXPORT_TABLES } = await import("../../server/exportAllTables");
  const { exportContext, selectRecords, unclassifiedTables } = await import("../../server/exportAll");
  const { purgeRule, unruledTables } = await import("../../server/customerPurge");
  const { computeDeletionScope } = await import("../../server/labReset");
  const prints = JSON.parse(fs.readFileSync("scripts/veritascan-item-fingerprints.json", "utf8"));

  // ── 1. The guard ──────────────────────────────────────────────────────────
  const items = () => SCAN_ITEMS.map((i: any) => ({ ...i }));
  const log = () => [...SCAN_ITEM_CHANGES] as any[];
  const run = (its: any[], lg: any[]) => checkScanItemChanges(its, lg, prints);
  const item24 = SCAN_ITEMS.find((i: any) => i.id === 24)!;
  check("1a. the items and the log as committed pass", run(items(), log()).length === 0, run(items(), log()).join(" | "));
  const changed = items(); changed.find((i) => i.id === 24)!.cola = "QC 99";
  const noEntry = run(changed, log());
  check("1b. the old gap: an item's COLA reference changed with no log entry fails, naming the item", noEntry.length === 1 && /^item 24: its text or references changed/.test(noEntry[0]), noEntry.join(" | "));
  const entry = (extra: any = {}) => ({ id: "2099-01-02-24", itemId: 24, date: "2099-01-02", summary: "COLA reference updated", before: { cola: item24.cola }, after: { cola: "QC 99" }, ...extra });
  check("1c. with an entry saying so, it passes", run(changed, [...log(), entry()]).length === 0, run(changed, [...log(), entry()]).join(" | "));
  check("1d. an entry whose before isn't what the item read fails", run(changed, [...log(), entry({ before: { cola: "QC 1" } })]).some((p) => /^item 24: its text or references changed/.test(p)));
  check("1e. an entry whose after isn't what the item reads fails", run(changed, [...log(), entry({ after: { cola: "QC 98" } })]).some((p) => /^item 24: cola reads "QC 99", not "QC 98"/.test(p)));
  const twice = items(); twice.find((i) => i.id === 24)!.cola = "QC 100";
  check("1f. a second change under the first entry fails", run(twice, [...log(), entry()]).some((p) => /^item 24: cola reads "QC 100", not "QC 99"/.test(p)));
  check("1g. and passes with its own entry", run(twice, [...log(), entry(), entry({ id: "2099-02-01-24", date: "2099-02-01", before: { cola: "QC 99" }, after: { cola: "QC 100" } })]).length === 0);
  const worded = items(); worded.find((i) => i.id === 24)!.question = "Made-up clarified wording?";
  const wordEntry = { id: "2099-01-03-24", itemId: 24, date: "2099-01-03", summary: "Wording clarified", before: { question: item24.question }, after: { question: "Made-up clarified wording?" } };
  check("1h. a wording change: fails without an entry, passes with one", run(worded, log()).length === 1 && run(worded, [...log(), wordEntry]).length === 0);
  const plus = [...items(), { id: 174, domain: "Quality Systems & QC", question: "Made-up new item?", tjc: "", cap: "", cfr: "", aabb: "", cola: "" }];
  check("1i. a new item fails without an entry and passes with { kind: \"added\" }", run(plus, log()).some((p) => /^item 174: is new/.test(p)) && run(plus, [...log(), { id: "2099-01-04-174", itemId: 174, date: "2099-01-04", summary: "Item added", kind: "added" }]).length === 0);
  const last = SCAN_ITEMS[SCAN_ITEMS.length - 1] as any;
  const minus = items().filter((i) => i.id !== last.id);
  const { id: _drop, ...lastText } = last;
  check("1j. a removed item fails without an entry and passes with { kind: \"removed\" } and its last text", run(minus, log()).some((p) => new RegExp(`^item ${last.id}: is no longer on the checklist`).test(p)) && run(minus, [...log(), { id: `2099-01-05-${last.id}`, itemId: last.id, date: "2099-01-05", summary: "Item removed", kind: "removed", before: lastText }]).length === 0);
  for (const [what, bad] of [
    ["a summary only, dated after the baseline", entry({ before: undefined, after: undefined })],
    ["an id used twice", { ...entry(), id: "2026-12-03-1" }],
    ["an em dash in the summary", entry({ summary: "COLA reference updated \u2014 see criteria" })],
    ["a day that isn't one", entry({ date: "2099-02-30" })],
    ["before and after naming different fields", entry({ after: { cap: "QC 99" } })],
    ["a field that isn't an item's", entry({ before: { notes: "x" }, after: { notes: "y" } })],
  ] as const) check(`1k. malformed entry refused: ${what}`, run(changed, [...log(), bad]).length > 0);
  const seeded = SCAN_ITEM_CHANGES.filter((c) => c.date === "2026-12-03");
  check("1l. the seeded log: one 2026-12-03 entry per item, summaries only, about COLA and AABB references",
    seeded.length === SCAN_ITEMS.length && new Set(seeded.map((c) => c.itemId)).size === SCAN_ITEMS.length && seeded.every((c) => !c.before && !c.after && /^(COLA|AABB) reference/.test(c.summary) && !/[\u2013\u2014]/.test(c.summary)));
  const w1 = wordingChange(wordEntry as any);
  check("1m. a wording change goes to the lab as before and after; a reference change as its summary only", w1?.before === item24.question && w1?.after === "Made-up clarified wording?" && wordingChange(entry() as any) === null && seeded.every((c) => wordingChange(c) === null));

  // ── 2. Who sees what ──────────────────────────────────────────────────────
  const U = (lab: number, rest = "") => `/api/labs/${lab}/veritascan/item-changes${rest}`;
  const get = async (who: any, lab = A) => call(who, "GET", U(lab));
  const created = (lab: number, at: string) => sqlite.prepare("UPDATE labs SET created_at = ? WHERE id = ?").run(at, lab);
  const expectFrom = (day: string) => SCAN_ITEM_CHANGES.filter((c) => c.date >= day).length;
  const fresh = await get(OTHER, X);
  check("2a. a new laboratory starts with nothing to review (baseline = the day it was created)", fresh.s === 200 && fresh.j.total === expectFrom(fresh.j.baseline) && fresh.j.changes.every((c: any) => c.date >= fresh.j.baseline) && !fresh.j.changes.some((c: any) => c.date === "2026-12-03"), fresh.text.slice(0, 200));
  created(A, "2026-11-01T14:00:00.000Z");
  const a0 = await get(EDITOR);
  check("2b. a lab created before the update sees every changed item", a0.s === 200 && a0.j.baseline === "2026-11-01" && a0.j.total === expectFrom("2026-11-01") && a0.j.unreviewed === a0.j.total && a0.j.unreviewedItems === SCAN_ITEMS.length && a0.j.since === "2026-12-03", JSON.stringify({ ...a0.j, changes: a0.j?.changes?.length }));
  created(X, "2026-12-04T15:00:00.000Z");
  const x0 = await get(OTHER, X);
  check("2c. a lab created after it doesn't", x0.s === 200 && x0.j.baseline === "2026-12-04" && x0.j.total === expectFrom("2026-12-04") && !x0.j.changes.some((c: any) => c.date === "2026-12-03"));
  for (const [stamp, sees, why] of [
    ["2026-12-03 15:00:00", true, "a lab created that day (SQLite's UTC stamp)"],
    ["2026-12-04T02:00:00.000Z", true, "a lab created at 9 PM Eastern that day (UTC already the next day)"],
    ["2026-12-04T12:00:00.000Z", false, "a lab created the next morning"],
  ] as const) {
    created(B, stamp);
    const r = await get(OWNER, B);
    check(`2d. ${why} ${sees ? "sees" : "doesn't see"} it`, r.s === 200 && r.j.changes.some((c: any) => c.date === "2026-12-03") === sees, `${stamp} -> ${r.j?.baseline}`);
  }
  const row1 = a0.j.changes.find((c: any) => c.id === "2026-12-03-1");
  check("2e. each change names the item, the day and a summary; nothing else of the log goes out", !!row1 && row1.itemId === 1 && row1.question === SCAN_ITEMS[0].question && row1.date === "2026-12-03" && row1.summary === "COLA reference updated; AABB reference updated" && row1.wording === null && row1.reviewed === null && !a0.text.includes("\"before\"") && !a0.text.includes("\"after\""));
  for (const [who, u, canMark] of [["an editor", EDITOR, true], ["a lab admin", ADMIN_A, true], ["the VeritaScan-only seat", SCAN_ONLY, true], ["a view-only reviewer", VIEWER, false], ["a Staff login", STAFF, false], ["Veritas support", SUPPORT, false]] as const) {
    const r = await get(u);
    check(`2f. ${who} reads the list${canMark ? " and may mark" : ", and may not mark"}`, r.s === 200 && r.j.total === a0.j.total && r.j.canMark === canMark, `${r.s} ${r.j?.canMark}`);
  }
  check("2g. another customer reads nothing of this lab's", [403, 404].includes((await get(OTHER, A)).s));

  // ── 4 (before). Answers on the lab's scans, as recorded ───────────────────
  const scan = await w.newScan(EDITOR, A, "Made-up Annual Readiness");
  const answers = SCAN_ITEMS.map((i: any) => ({ itemId: i.id, status: i.id <= 40 ? "Compliant" : i.id <= 45 ? "Needs Attention" : "Not Assessed", notes: i.id === 1 ? "Made-up: binder 2" : "", owner: i.id === 2 ? "Typed Owner" : "", dueDate: i.id === 41 ? "2027-01-15" : "" }));
  await call(EDITOR, "PUT", `/api/labs/${A}/veritascan/scans/${scan}/items`, { items: answers });
  const snapItems = () => JSON.stringify(all("SELECT * FROM veritascan_items WHERE scan_id = ? ORDER BY item_id", scan));
  const snapScan = () => JSON.stringify(one("SELECT * FROM veritascan_scans WHERE id = ?", scan));
  const items0 = snapItems(), scan0 = snapScan();
  const read0 = (await call(EDITOR, "GET", `/api/labs/${A}/veritascan/scans/${scan}/items`)).text;

  // ── 3. Mark reviewed ──────────────────────────────────────────────────────
  const mark = (who: any, ids: unknown, lab = A) => call(who, "POST", U(lab, "/review"), { change_ids: ids });
  const marks = (lab = A) => one("SELECT COUNT(*) AS n FROM veritascan_item_change_reviews WHERE lab_id = ?", lab).n as number;
  const reviewAudits = () => w.audits("scan_item_change_review");
  const m1 = await mark(EDITOR, ["2026-12-03-1"]);
  const r1 = one("SELECT * FROM veritascan_item_change_reviews WHERE lab_id = ? AND change_id = ?", A, "2026-12-03-1");
  check("3a. an editor marks one: stored for this lab with who and when", m1.s === 200 && m1.j.reviewed === 1 && !!r1 && r1.item_id === 1 && r1.reviewed_by_user_id === EDITOR.id && r1.reviewed_by_name === "Ed Editor" && /^\d{4}-\d{2}-\d{2}T/.test(r1.reviewed_at), m1.text);
  const au1 = reviewAudits();
  check("3b. one audit row, in the lab owner's trail, before and after", au1.length === 1 && au1[0].user_id === EDITOR.id && au1[0].owner_user_id === OWNER.id && au1[0].module === "veritascan" && au1[0].entity_id === String(A)
    && JSON.parse(au1[0].before_json).reviewed === false && JSON.parse(au1[0].after_json).change_ids.join() === "2026-12-03-1" && JSON.parse(au1[0].after_json).reviewed_by === "Ed Editor", JSON.stringify(au1[0] ?? null));
  const a1 = await get(EDITOR);
  check("3c. the list counts it reviewed: one fewer to review, and says who", a1.j.unreviewed === a0.j.total - 1 && a1.j.unreviewedItems === SCAN_ITEMS.length - 1 && a1.j.changes.find((c: any) => c.id === "2026-12-03-1").reviewed?.by === "Ed Editor");
  const again = await mark(OWNER, ["2026-12-03-1"]);
  check("3d. marking it again changes nothing: the first person and time stay, no second audit row", again.s === 200 && again.j.reviewed === 0 && again.j.already === 1 && JSON.stringify(one("SELECT * FROM veritascan_item_change_reviews WHERE lab_id = ? AND change_id = ?", A, "2026-12-03-1")) === JSON.stringify(r1) && reviewAudits().length === 1);
  const n1 = marks(), au1n = reviewAudits().length;
  for (const [who, u, codeOk] of [
    ["a view-only reviewer", VIEWER, (r: any) => r.s === 403],
    ["a Staff login", STAFF, (r: any) => r.s === 403],
    ["another customer", OTHER, (r: any) => r.s === 403 || r.s === 404],
    ["Veritas support", SUPPORT, (r: any) => r.s === 403 && r.j?.code === "VLS_SUPPORT_CANNOT_SIGN"],
  ] as const) {
    const r = await mark(u, ["2026-12-03-2"]);
    check(`3e. ${who} can't mark one reviewed; nothing stored`, codeOk(r) && marks() === n1 && reviewAudits().length === au1n, `${r.s} ${r.text.slice(0, 120)}`);
  }
  for (const [what, ids, code] of [["no ids", [], "NO_CHANGES"], ["not a list", "2026-12-03-2", "NO_CHANGES"], ["an id that isn't one", ["made-up"], "CHANGE_UNKNOWN"], ["a real one with an unknown one", ["2026-12-03-2", "made-up"], "CHANGE_UNKNOWN"]] as const) {
    const r = await mark(EDITOR, ids);
    check(`3f. ${what}: refused, nothing stored`, r.s === 400 && r.j?.code === code && marks() === n1, r.text.slice(0, 160));
  }
  const xr = await mark(OTHER, ["2026-12-03-1"], X);
  check("3g. a lab created after the update can't mark it (it isn't the lab's to review)", xr.s === 400 && xr.j?.code === "CHANGE_UNKNOWN" && marks(X) === 0);
  check("3h. the VeritaScan-only seat and a lab admin mark one each", (await mark(SCAN_ONLY, ["2026-12-03-2"])).s === 200 && (await mark(ADMIN_A, ["2026-12-03-3"])).s === 200 && marks() === 3);
  const staffView = await get(STAFF), viewerView = await get(VIEWER);
  check("3i. a Staff login sees the marks without the coworker's name; a view-only reviewer sees it",
    staffView.j.changes.find((c: any) => c.id === "2026-12-03-1").reviewed?.by === null && !!staffView.j.changes.find((c: any) => c.id === "2026-12-03-1").reviewed?.at && !/Ed Editor/.test(staffView.text) && viewerView.j.changes.find((c: any) => c.id === "2026-12-03-1").reviewed?.by === "Ed Editor");
  const rest = (await get(OWNER)).j.changes.filter((c: any) => !c.reviewed).map((c: any) => c.id);
  const auBefore = reviewAudits().length;
  const allDone = await mark(OWNER, rest);
  const aAll = await get(OWNER);
  check("3j. mark all: every one reviewed, nothing left, one audit row naming them", allDone.s === 200 && allDone.j.reviewed === rest.length && aAll.j.unreviewed === 0 && aAll.j.unreviewedItems === 0 && aAll.j.since === null && marks() === a0.j.total
    && reviewAudits().length === auBefore + 1 && JSON.parse(reviewAudits()[auBefore].after_json).change_ids.length === rest.length, allDone.text.slice(0, 160));
  created(B, "2026-11-01T14:00:00.000Z");
  const b1 = await get(OWNER, B);
  check("3k. marks are per lab: the owner's other lab of the same system still has every one to review", b1.j.unreviewed === b1.j.total && b1.j.total === a0.j.total && marks(B) === 0);

  // ── 4. Answers never change ───────────────────────────────────────────────
  check("4a. the answers recorded on the scan's items are exactly as they were", snapItems() === items0 && snapScan() === scan0);
  check("4b. and the scan reads the same", (await call(EDITOR, "GET", `/api/labs/${A}/veritascan/scans/${scan}/items`)).text === read0);

  // ── 5. Records, the per-customer delete, the lab reset and the orphan-lab purge ─
  check("5a. the table is in the export, by lab, and has a purge rule", (EXPORT_TABLES as any).veritascan_item_change_reviews?.scope.kind === "lab" && purgeRule("veritascan_item_change_reviews")?.kind === "delete" && unclassifiedTables(sqlite).length === 0 && unruledTables(sqlite).length === 0, [...unclassifiedTables(sqlite), ...unruledTables(sqlite)].join(", "));
  created(X, "2026-11-20T14:00:00.000Z");
  check("5b. (the other customer's older lab marks one)", (await mark(OTHER, ["2026-12-03-5"], X)).s === 200 && marks(X) === 1);
  const recA = selectRecords(sqlite, "veritascan_item_change_reviews", exportContext(sqlite, A)!)!, recX = selectRecords(sqlite, "veritascan_item_change_reviews", exportContext(sqlite, X)!)!;
  check("5c. each lab's records hand back its own marks and no other's", recA.rows.length === a0.j.total && recA.rows.every((r: any) => r.lab_id === A) && recX.rows.length === 1 && recX.rows[0].lab_id === X);
  const start = await call(OWNER, "POST", `/api/labs/${A}/export-all`, {});
  let ready: any = null;
  for (let i = 0; i < 480 && !ready; i++) {
    const st = await call(OWNER, "GET", `/api/labs/${A}/export-all`);
    if (st.j?.job?.status === "running") { await new Promise((r) => setTimeout(r, 500)); continue; }
    ready = st.j?.ready?.[0] ?? { none: true, body: st.text.slice(0, 200) };
  }
  const tok = ready?.id ? await call(OWNER, "POST", `/api/labs/${A}/export-all/${ready.id}/download-token`, {}) : null;
  const zip = tok?.j?.url ? await JSZip.loadAsync(Buffer.from(await (await fetch(base + tok.j.url)).arrayBuffer())) : null;
  const jf = zip?.file("Records/JSON/veritascan_item_change_reviews.json");
  const json = jf ? JSON.parse(await jf.async("string")) : [];
  check("5d. Download all of this lab's records carries the lab's reviewed marks, who and when", json.length === a0.j.total && json.some((r: any) => r.change_id === "2026-12-03-1" && r.reviewed_by_name === "Ed Editor" && !!r.reviewed_at) && json.every((r: any) => r.lab_id === A), `${start.s} ${JSON.stringify(ready).slice(0, 200)} ${json.length}`);
  const scope = computeDeletionScope(sqlite, [A]);
  check("5e. the admin lab reset reaches the marks by lab", (scope.scope.veritascan_item_change_reviews?.size ?? 0) === a0.j.total);
  const routesSrc = fs.readFileSync("server/routes.ts", "utf8");
  const orphan = routesSrc.slice(routesSrc.indexOf('app.post("/api/admin/purge-orphan-lab"'), routesSrc.indexOf('sqlite.prepare("DELETE FROM labs WHERE id = ?").run(id);'));
  check("5f. the orphan-lab purge clears them by name before the lab row", orphan.includes('sqlite.prepare("DELETE FROM veritascan_item_change_reviews WHERE lab_id = ?").run(id);'));
  const purge = async (body: any) => { const r = await fetch(`${base}/api/admin/customer-purge`, { method: "POST", headers: { "Content-Type": "application/json", "x-admin-secret": w.ADMIN }, body: JSON.stringify(body) }); return { s: r.status, j: (await r.json()) as any }; };
  const dry = await purge({ ownerUserId: OTHER.id });
  const plan = dry.j.plan ?? dry.j;
  check("5g. the per-customer delete plans the other customer's marks", dry.s === 200 && plan.rowsByTable?.veritascan_item_change_reviews === 1, JSON.stringify(dry.j).slice(0, 300));
  const done = await purge({ ownerUserId: OTHER.id, dryRun: false, confirm: plan.confirmPhrase, expectedTotal: plan.totalRows });
  check("5h. and deletes them, leaving this lab's", done.s === 200 && marks(X) === 0 && marks(A) === a0.j.total, `${done.s} ${JSON.stringify(done.j).slice(0, 300)}`);

  w.finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
