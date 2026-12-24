// tests/integration/pt-investigations-by-analyte.test.ts
//
// One PT investigation per failing analyte, grouped when one cause explains several (Michael 2026-12-24: "many times failures
// across multiple analytes are for the same reason (if you swap samples 1 and 3, all analytes will fail for both). Give them a way
// to group them."; server/ptInvestigations.ts, server/ptInvestigationRows.ts, shared/ptInvestigation.ts, server/ptApiImport.ts).
// Boots the REAL routes on a scratch SQLite file with made-up labs, people and PT results only. It pins:
//   1. "Open an investigation" opens one per failing analyte, each holding that analyte's results and samples only; again: refused
//      (ALL_HELD); one analyte already held: refused (ANALYTE_HELD); another analyte, or the whole event: opened
//   2. grouping two of one event: a new grouped investigation with every sample, the others read-only and unlisted, pointing to it
//      (PUT and sign refused, GROUPED); audit rows name the analytes; a review linking one before reads as grouped
//   3. grouping is refused for one id, a whole-event investigation, another event's, another lab's, a signed one, a view-only seat
//   4. a grouped one with another added to it; ungrouping is refused while a signature stands; after unlock it ungroups: each comes
//      back live with the grouped one's answers and its own samples, the grouped one kept and ended
//   5. one sign-off on a grouped investigation covers every analyte: signed and locked, the printed investigation names them all,
//      and the printed review says which investigation holds each result
//   6. the import opens one per failing analyte; a batch's old whole-event ones split by analyte (dry run, count required, the
//      started one left and listed with who started it, read-back), and undo still removes everything the batch made
// Run: npx tsx tests/integration/pt-investigations-by-analyte.test.ts (scratch DB_PATH)
import { inspectionWorld, type Login } from "./inspectionFixture";
import { PT_API_COLUMNS } from "../../shared/ptApiImport";

const PW = ["In", "spect", "7x!"].join("-"); // the fixture's made-up password

async function main() {
  const w = await inspectionWorld("ptana");
  const { A, B, X, ORG, call, check, one, all, seed, sqlite, member, seat, login, finish, now, base, ADMIN } = w;
  const { OWNER, OTHER, EDITOR, VIEWER, ADMIN_A } = w;
  const P = (rest: string, lab = A) => `/api/labs/${lab}/pt/${rest}`;
  const staffLabId = Number(one("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", A).id);

  // Made-up program and results: samples 1 and 3 swapped, so Glucose and Sodium both fail on 1 and 3; Potassium passes.
  const prog = seed("pt_enrollments_v2", { user_id: OWNER.id, lab_id: A, vendor: "CAP", program_name: "Chemistry Core", pt_category: "General Chemistry", year_enrolled: 2026 });
  const rec = async (body: any, lab = A, who: Login = EDITOR) => (await call(who, "POST", P("results", lab), { enrollment_id: prog, event_date: "2026-05-04", event_id: "2026-S", ...body })).j.id;
  const glu1 = await rec({ analyte: "Glucose", your_result: 60, peer_mean: 120, acceptable_low: 108, acceptable_high: 132, pass_fail: "fail", your_method: "Hexokinase" });
  const glu3 = await rec({ analyte: "Glucose", your_result: 121, peer_mean: 61, acceptable_low: 55, acceptable_high: 67, pass_fail: "fail", your_method: "Hexokinase" });
  const na1 = await rec({ analyte: "Sodium", your_result: 128, peer_mean: 145, acceptable_low: 141, acceptable_high: 149, pass_fail: "fail", your_method: "ISE" });
  const na3 = await rec({ analyte: "Sodium", your_result: 146, peer_mean: 129, acceptable_low: 125, acceptable_high: 133, pass_fail: "fail", your_method: "ISE" });
  const k1 = await rec({ analyte: "Potassium", your_result: 4.1, peer_mean: 4.0, pass_fail: "pass" });
  const otherEv = await rec({ event_id: "2026-T", analyte: "Glucose", your_result: 50, peer_mean: 100, pass_fail: "fail" });

  const roleRow = (emp: number, role: string) => seed("staff_roles", { employee_id: emp, lab_id: staffLabId, role });
  const INV = await login("inv", "Ina Investigator"); member(A, INV); seat(OWNER.id, INV, A);
  const invEmp = w.roster("Ina", "Investigator"); sqlite.prepare("UPDATE staff_employees SET login_user_id = ? WHERE id = ?").run(INV.id, invEmp); roleRow(invEmp, "TC");
  const MD = await login("md", "Dr Mara Director"); member(A, MD); seat(OWNER.id, MD, A, { type: "view_only", perms: { mode: "view_all" } });
  sqlite.prepare("UPDATE labs SET medical_director_email = ? WHERE id = ?").run(MD.email, A);

  const open = (body: any, who: Login = EDITOR) => call(who, "POST", P("investigations"), body);
  const get = (id: number, who: Login = EDITOR) => call(who, "GET", P(`investigations/${id}`));
  const list = async (resultId: number) => (await call(EDITOR, "GET", `${P("investigations")}?result_id=${resultId}`)).j as any[];
  const group = (ids: number[], who: Login = EDITOR, lab = A) => call(who, "POST", P("investigations/group", lab), { ids });
  const ungroup = (id: number, who: Login = EDITOR) => call(who, "POST", P(`investigations/${id}/ungroup`), {});
  const save = (id: number, content: any) => call(EDITOR, "PUT", P(`investigations/${id}`), { content });
  const sign = (id: number, who: Login, role: string) => call(who, "POST", P(`investigations/${id}/sign`), { role, typed_name: who.name, password: PW });
  const rowOf = (id: number) => one("SELECT * FROM pt_investigations WHERE id = ?", id);
  const idsOf = (id: number) => JSON.parse(rowOf(id).result_ids_json) as number[];

  // ── 1. One per failing analyte ─────────────────────────────────────────────
  const o = await open({ result_id: glu1 });
  const opened = (o.j?.opened ?? []) as Array<{ id: number; analytes: string[] }>;
  const gInv = opened.find((x) => x.analytes[0] === "Glucose")?.id ?? 0, nInv = opened.find((x) => x.analytes[0] === "Sodium")?.id ?? 0;
  check("1a. one investigation for each failing analyte, Potassium (passed) gets none", o.s === 201 && opened.length === 2 && gInv > 0 && nInv > 0, `${o.s} ${o.text.slice(0, 300)}`);
  const gv = (await get(gInv)).j;
  check("1b. each holds that analyte's results and samples only, prefilled from them", JSON.stringify(idsOf(gInv)) === JSON.stringify([glu1, glu3].sort((a, b) => a - b))
    && gv.scope === "analyte" && gv.analytes.join() === "Glucose" && gv.content.samples.length === 2 && gv.content.samples.every((s: any) => s.analyte === "Glucose") && gv.content.instrument_method === "Hexokinase"
    && rowOf(gInv).analyte === "Glucose", JSON.stringify({ ids: idsOf(gInv), scope: gv.scope, analytes: gv.analytes, samples: gv.content?.samples?.length }));
  const l1 = await list(k1);
  check("1c. both listed under the event with what each covers", l1.length === 2 && l1.every((r) => r.scope === "analyte" && r.signed === false) && l1.map((r) => r.analytes[0]).sort().join() === "Glucose,Sodium");
  const again = await open({ result_id: glu1 }), heldOne = await open({ result_id: glu1, analyte: "glucose " });
  check("1d. again: every failing analyte already has one (ALL_HELD); one already held is refused with its investigation (ANALYTE_HELD)", again.s === 409 && again.j.code === "ALL_HELD" && heldOne.s === 409 && heldOne.j.code === "ANALYTE_HELD" && heldOne.j.investigation_id === gInv, `${again.s} ${heldOne.s} ${heldOne.text.slice(0, 160)}`);
  const kOpen = await open({ result_id: glu1, analyte: "Potassium" }), nope = await open({ result_id: glu1, analyte: "Chloride" });
  const kInv = Number(kOpen.j?.id);
  check("1e. another analyte opens on its own; one not in the event is refused", kOpen.s === 201 && kOpen.j.scope === "analyte" && kOpen.j.analytes.join() === "Potassium" && nope.s === 400 && nope.j.code === "NO_SUCH_ANALYTE");
  const whole = await open({ result_id: glu1, whole_event: true });
  const wInv = Number(whole.j?.id);
  check("1f. one of the whole event still opens, as before", whole.s === 201 && whole.j.scope === "event" && whole.j.analytes.length === 3 && idsOf(wInv).length === 5);
  check("1g. an audit row names the analyte each was opened for", w.audits("pt_investigation", gInv).some((a: any) => a.action === "create" && /investigation of Glucose/.test(a.entity_label)));

  // A review linking the Glucose investigation before it is grouped
  const ev0 = (await call(EDITOR, "GET", P(`events/${glu1}`))).j;
  const rv = await call(EDITOR, "POST", P("event-reviews"), { result_id: glu1, review_token: ev0.review_token, corrective_action_ids: [], finding_ids: [], investigation_ids: [gInv] });
  check("1h. the review offers each investigation with its analytes, and links one", rv.s === 201 && ev0.options.investigations.find((v: any) => v.id === gInv)?.analytes?.join() === "Glucose", `${rv.s} ${rv.text.slice(0, 160)}`);

  // ── 2. Grouping ────────────────────────────────────────────────────────────
  const gr = await group([nInv, gInv]);
  const G = Number(gr.j?.id);
  check("2a. grouping two of the event makes one grouped investigation with every sample and result of both", gr.s === 201 && gr.j.scope === "group" && gr.j.analytes.join() === "Glucose,Sodium"
    && gr.j.content.samples.length === 4 && JSON.stringify(idsOf(G)) === JSON.stringify([glu1, glu3, na1, na3].sort((a, b) => a - b)) && gr.j.members.map((m: any) => m.id).join() === [gInv, nInv].join(),
    `${gr.s} ${gr.text.slice(0, 300)}`);
  const l2 = await list(glu1);
  check("2b. the ones grouped aren't listed; the grouped one lists them", !l2.some((r) => r.id === gInv || r.id === nInv) && l2.find((r) => r.id === G)?.members?.length === 2);
  const gm = (await get(gInv)).j;
  check("2c. a grouped one reads where it went, can't be signed, and refuses a save and a signature (GROUPED)", gm.grouped_into_id === G && gm.can.sign === false
    && (await save(gInv, gm.content)).j?.code === "GROUPED" && (await sign(gInv, INV, "investigator")).j?.code === "GROUPED" && rowOf(gInv).grouped_into_id === G);
  check("2d. audit rows: the grouped one names both analytes; each one grouped names where it went", w.audits("pt_investigation", G).some((a: any) => a.action === "create" && /grouped investigation of Glucose, Sodium/.test(a.entity_label))
    && w.audits("pt_investigation", gInv).some((a: any) => new RegExp(`grouped into investigation #${G}`).test(a.entity_label)) && w.audits("pt_investigation", nInv).some((a: any) => new RegExp(`grouped into investigation #${G}`).test(a.entity_label)));
  const ev1 = (await call(EDITOR, "GET", P(`events/${glu1}`))).j;
  const linked = ev1.reviews?.[0]?.investigations?.[0];
  check("2e. the review that linked it reads it as grouped into the new one; only live ones are offered to a new review", linked?.id === gInv && linked.grouped_into_id === G
    && ev1.options.investigations.some((v: any) => v.id === G) && !ev1.options.investigations.some((v: any) => v.id === gInv), JSON.stringify(linked));

  // ── 3. Refusals ────────────────────────────────────────────────────────────
  const otherInv = Number((await open({ result_id: otherEv })).j?.id);
  const xProg = seed("pt_enrollments_v2", { user_id: OTHER.id, lab_id: X, vendor: "API", program_name: "Lab X Program", pt_category: "General Chemistry", year_enrolled: 2026 });
  const xRes = (await call(OTHER, "POST", P("results", X), { enrollment_id: xProg, event_date: "2026-05-04", event_id: "X-1", analyte: "Glucose", pass_fail: "fail" })).j.id;
  const xInv = Number((await call(OTHER, "POST", P("investigations", X), { result_id: xRes })).j?.id);
  check("3a. one id is refused; a whole-event one is refused; another event's is refused; another lab's isn't found; a view-only seat can't",
    (await group([G])).j?.code === "GROUP_NEEDS_TWO" && (await group([G, wInv])).j?.code === "WHOLE_EVENT" && (await group([kInv, otherInv])).j?.code === "NOT_SAME_EVENT"
    && (await group([kInv, xInv])).s === 404 && (await group([G, kInv], VIEWER)).s === 403 && rowOf(kInv).grouped_into_id == null);

  // ── 4. Adding to a group, then ungrouping ──────────────────────────────────
  const add = await group([G, kInv]);
  check("4a. a grouped one with another adds it: three analytes, one investigation", add.s === 200 && Number(add.j.id) === G && add.j.analytes.join() === "Glucose,Potassium,Sodium" && add.j.members.length === 3 && rowOf(kInv).grouped_into_id === G,
    `${add.s} ${add.text.slice(0, 200)}`);
  const { PT_INV_GRID_KEYS } = await import("../../shared/ptInvestigation");
  const complete = (c: any) => ({
    ...c, category: "chem_core", event_number: "1", vendor: "CAP", grid: Object.fromEntries(PT_INV_GRID_KEYS.map((k, i) => [k, i === 4 ? "yes" : "no"])),
    findings: "Samples 1 and 3 were swapped at reconstitution; every analyte on both failed.", root_causes: ["pre_analytic"], action: "Relabeled the rack layout; second-person check at reconstitution; repeats acceptable.",
    retraining_required: "no", patient_impact: "no", patient_impact_how: "A proficiency testing handling error only; patient runs that day showed no shift.",
  });
  const c3 = complete((await get(G)).j.content);
  check("4b. the grouped one saves a shared cause and corrective action", (await save(G, c3)).s === 200);
  await sign(G, INV, "investigator");
  check("4c. ungrouping is refused while a signature stands (SIGNED)", (await ungroup(G)).j?.code === "SIGNED");
  await call(ADMIN_A, "POST", P(`investigations/${G}/unlock`), { reason: "Potassium was its own problem" });
  const ug = await ungroup(G);
  const back = await Promise.all([gInv, nInv, kInv].map(async (id) => (await get(id)).j));
  check("4d. after unlock it ungroups: each comes back live with the shared answers and its own samples only", ug.s === 200 && ug.j.investigations.length === 3
    && back.every((v) => v.grouped_into_id === null && !v.ended && v.content.findings === c3.findings && v.content.samples.length > 0 && v.content.samples.every((s: any) => s.analyte === v.analytes[0]))
    && back.reduce((n, v) => n + v.content.samples.length, 0) === c3.samples.length, `${ug.s} ${ug.text.slice(0, 200)}`);
  const gEnded = (await get(G)).j;
  check("4e. the grouped one is kept, ended, read-only, unlisted; an audit row says it was ungrouped", gEnded.ended?.reason === "ungrouped" && gEnded.can.sign === false && (await save(G, c3)).j?.code === "ENDED"
    && !(await list(glu1)).some((r) => r.id === G) && w.audits("pt_investigation", G).some((a: any) => /ungrouped into 3 investigations/.test(a.entity_label)));
  check("4f. an ended one can't be grouped again", (await group([G, gInv])).j?.code === "ENDED");

  // ── 5. One sign-off covers every analyte of a grouped one ──────────────────
  const G2 = Number((await group([gInv, nInv])).j?.id);
  await save(G2, complete((await get(G2)).j.content));
  const s1 = await sign(G2, INV, "investigator"), s2 = await sign(G2, ADMIN_A, "administrative_director"), s3 = await sign(G2, MD, "medical_director");
  const g2 = (await get(G2)).j;
  check("5a. the grouped investigation is signed once, in order, and locks for both analytes", s1.s === 200 && s2.s === 200 && s3.s === 200 && g2.state === "locked" && g2.analytes.join() === "Glucose,Sodium", `${s1.s} ${s2.s} ${s3.s}`);
  check("5b. a locked grouped one can't be ungrouped, and one in it can't be signed apart", (await ungroup(G2)).j?.code === "SIGNED" && (await sign(gInv, INV, "investigator")).j?.code === "GROUPED");
  const { buildPtInvestigationHTML } = await import("../../server/ptInvestigationPdf");
  const html = buildPtInvestigationHTML(g2, { labName: "Made-up Lab", clia: "99D0000001" });
  check("5c. the printed investigation names every analyte and says one sign-off covers them", /Analytes: Glucose, Sodium\. One investigation for 2 analytes with one cause, grouped from investigations #\d+, #\d+; its sign-offs cover every analyte listed\./.test(html) && !/\u2014/.test(html));
  const kHtml = buildPtInvestigationHTML((await get(kInv)).j, { labName: "Made-up Lab", clia: "99D0000001" });
  check("5d. a per-analyte one prints its analyte", /Analyte: Potassium\./.test(kHtml));
  const ev2 = (await call(EDITOR, "GET", P(`events/${glu1}`))).j;
  const rv2 = await call(EDITOR, "POST", P("event-reviews"), { result_id: glu1, review_token: ev2.review_token, corrective_action_ids: [], finding_ids: [], investigation_ids: [G2, kInv] });
  const { ptReviewPrintable } = await import("../../server/ptReviews");
  const { ptEventsOfLab } = await import("../../server/ptEvents");
  const { buildPtReviewHTML } = await import("../../server/ptReviewPdf");
  const pr = ptReviewPrintable(sqlite, A, one("SELECT * FROM pt_event_reviews WHERE lab_id = ? ORDER BY id DESC LIMIT 1", A), ptEventsOfLab(sqlite, A));
  const holderOf = (analyte: string) => pr.results.find((r) => r.analyte === analyte)?.investigation_id;
  const rhtml = buildPtReviewHTML([pr], { labName: "Made-up Lab", clia: "99D0000001" });
  check("5e. the printed review says which investigation holds each result: the grouped one for Glucose and Sodium, Potassium's own",
    rv2.s === 201 && pr.results.filter((r) => r.analyte === "Glucose" || r.analyte === "Sodium").every((r) => r.investigation_id === G2) && holderOf("Potassium") === kInv
    && (rhtml.match(new RegExp(`In investigation #${G2}<`, "g")) ?? []).length === 4 && rhtml.includes(`PT investigation #${G2} of Glucose, Sodium (Signed and locked)`), `${rv2.s} ${JSON.stringify(pr.results.map((r: any) => [r.analyte, r.investigation_id]))}`);
  check("5f. a sister lab reads none of it", (await call(EDITOR, "GET", P("investigations", B))).s !== 200 || ((await call(EDITOR, "GET", P("investigations", B))).j || []).length === 0);

  // ── 6. The import, and splitting a batch's whole-event investigations ─────
  sqlite.prepare("UPDATE labs SET organization_id = ?, clia_number = ? WHERE id = ?").run(ORG, "99D0000001", A);
  const HEAD = PT_API_COLUMNS.map((c) => `"${c}"`).join(",");
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const row = (event: string, sample: string, analyte: string, result: string, expected: string, mean: string, perf: string) =>
    ["10001", "99D0000001", "Lab A", "Testville", "TN", "2026", event, "1", "09/29/2026", "Chemistry", "Routine Chemistry", sample, analyte, result, expected, mean, "3.1", perf, "Made-up analyzer", ""].map(q).join(",");
  const csv = [HEAD,
    row("2", "CH-21", "GLUCOSE", "60", "108 - 132", "120", "Unacceptable"), row("2", "CH-23", "GLUCOSE", "121", "55 - 67", "61", "Unacceptable"),
    row("2", "CH-21", "SODIUM", "128", "141 - 149", "145", "Unacceptable"), row("2", "CH-22", "POTASSIUM", "4.1", "3.8 - 4.4", "4.1", "Acceptable"),
    row("3", "CH-31", "CALCIUM", "7.0", "9.0 - 10.0", "9.5", "Unacceptable"), row("3", "CH-32", "CHLORIDE", "90", "100 - 108", "104", "Unacceptable"),
    row("1", "CH-11", "UREA", "5", "10 - 14", "12", "Unacceptable"), row("1", "CH-12", "CREATININE", "3.0", "0.8 - 1.2", "1.0", "Unacceptable"),
  ].join("\r\n");
  const form = (fields: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, v); f.append("files", new Blob([csv], { type: "text/csv" }), "AnalyteDetail Chemistry.csv"); return f; };
  const adminPost = async (path: string, body: FormData | object) => {
    const isForm = body instanceof FormData;
    const r = await fetch(base + path, { method: "POST", headers: { "x-admin-secret": ADMIN, ...(isForm ? {} : { "Content-Type": "application/json" }) }, body: isForm ? body : JSON.stringify(body) });
    return { s: r.status, j: await r.json().catch(() => null) as any };
  };
  const pv = await adminPost("/api/admin/pt/api-import/preview", form({ organizationId: String(ORG) }));
  const im = await adminPost("/api/admin/pt/api-import", form({ organizationId: String(ORG), label: "split test", isTest: "1", expectedTotal: String(pv.j?.totals?.results_to_add) }));
  const batchId = Number(im.j?.batch_id);
  const made = all("SELECT * FROM pt_investigations WHERE import_batch_id = ? ORDER BY id", batchId);
  check("6a. the import opens one investigation per failing analyte: 2 + 2 + 2 across three events, each opened by the import", im.s === 201 && made.length === 6 && made.every((r: any) => r.analyte && r.created_by_user_id === 0)
    && made.filter((r: any) => r.analyte === "GLUCOSE").length === 1 && JSON.parse(made.find((r: any) => r.analyte === "GLUCOSE").content_json).samples.length === 2, `${im.s} ${JSON.stringify(made.map((r: any) => r.analyte))}`);
  // Make them as the import made them before 12/24: one per event, holding the whole event (old rows, analyte NULL).
  const { ptInvPrefill } = await import("../../shared/ptInvestigation");
  const events = ptEventsOfLab(sqlite, A).filter((e: any) => e.results.some((r: any) => r.imported?.batch_id === batchId));
  sqlite.prepare("DELETE FROM pt_investigations WHERE import_batch_id = ?").run(batchId);
  const legacy = events.map((e: any) => Number(sqlite.prepare(
    "INSERT INTO pt_investigations (lab_id, result_ids_json, event_label, program_label, content_json, created_by_user_id, created_by_name, created_at, updated_by_user_id, updated_at, import_batch_id) VALUES (?, ?, ?, ?, ?, 0, 'API import (split test)', ?, 0, ?, ?)"
  ).run(A, JSON.stringify(e.results.map((r: any) => r.id).sort((a: number, b: number) => a - b)), e.name, e.program, JSON.stringify(ptInvPrefill(e)), now, now, batchId).lastInsertRowid));
  const ev3 = events.find((e: any) => e.name === "Event 3")!, ev1e = events.find((e: any) => e.name === "Event 1")!;
  const startedId = legacy[events.indexOf(ev3)], linkedId = legacy[events.indexOf(ev1e)];
  // Someone started Event 3's: saved the form.
  sqlite.prepare("UPDATE pt_investigations SET updated_by_user_id = ?, updated_at = ? WHERE id = ?").run(EDITOR.id, new Date(Date.now() + 1000).toISOString(), startedId);
  check("6b. three old whole-event investigations stand for the batch", Number(one(`SELECT COUNT(*) AS n FROM pt_investigations WHERE import_batch_id = ? AND analyte IS NULL`, batchId).n) === 3);
  const dry = await adminPost(`/api/admin/pt/api-import/${batchId}/split-by-analyte`, {});
  const left = (dry.j?.left ?? []) as any[];
  check("6c. the dry run: two split into four (Event 2's Glucose and Sodium, Event 1's Urea and Creatinine); Event 3's, started, is left and says who saved it; nothing written",
    dry.s === 200 && dry.j.dryRun === true && dry.j.to_split === 2 && dry.j.to_make === 4 && left.length === 1 && left[0].investigation_id === startedId && left[0].why === "started"
    && left[0].started_by?.[0]?.how === "saved the form" && left[0].started_by[0].name === "Ed Editor" && left[0].failing_analytes.join() === "CALCIUM,CHLORIDE"
    && Number(one("SELECT COUNT(*) AS n FROM pt_investigations WHERE import_batch_id = ?", batchId).n) === 3, JSON.stringify(dry.j).slice(0, 500));
  check("6d. a count that isn't the dry run's writes nothing (COUNT_CHANGED)", (await adminPost(`/api/admin/pt/api-import/${batchId}/split-by-analyte`, { dryRun: false, expectedTotal: 5 })).j?.code === "COUNT_CHANGED"
    && Number(one("SELECT COUNT(*) AS n FROM pt_investigations WHERE import_batch_id = ?", batchId).n) === 3);
  const go = await adminPost(`/api/admin/pt/api-import/${batchId}/split-by-analyte`, { dryRun: false, expectedTotal: 4 });
  const after = all("SELECT * FROM pt_investigations WHERE import_batch_id = ? ORDER BY id", batchId);
  const newOnes = after.filter((r: any) => r.split_from_id != null);
  check("6e. split: the two are kept, ended ('split'); four per-analyte ones replace them, opened by the import; the started one untouched",
    go.s === 200 && go.j.split === 2 && go.j.made === 4 && after.filter((r: any) => r.ended_reason === "split").map((r: any) => r.id).sort().join() === legacy.filter((id) => id !== startedId).sort().join()
    && newOnes.length === 4 && newOnes.every((r: any) => r.analyte && r.created_by_user_id === 0 && r.created_by_name === "API import (split test)" && r.ended_at == null)
    && newOnes.map((r: any) => r.analyte).sort().join() === "CREATININE,GLUCOSE,SODIUM,UREA" && rowOf(startedId).ended_at == null && rowOf(startedId).analyte == null, JSON.stringify(go.j).slice(0, 400));
  check("6f. read back: 4 live per-analyte, 1 live whole-event, 2 split; the batch report counts the 5 live ones; an audit row per split", go.j.now.live_per_analyte === 4 && go.j.now.live_whole_event === 1 && go.j.now.split === 2
    && (await (await fetch(`${base}/api/admin/pt/api-import/${batchId}`, { headers: { "x-admin-secret": ADMIN } })).json() as any).totals.investigations === 5
    && w.audits("pt_investigation", linkedId).some((a: any) => /replaced by one for each failing analyte/.test(a.entity_label)), JSON.stringify(go.j.now));
  const again2 = await adminPost(`/api/admin/pt/api-import/${batchId}/split-by-analyte`, {});
  check("6g. a second dry run finds nothing more to split", again2.j?.to_split === 0 && again2.j.to_make === 0 && again2.j.left_count === 1);
  const glu2 = newOnes.find((r: any) => r.analyte === "GLUCOSE");
  check("6h. a split one holds its analyte's samples only", JSON.parse(glu2.content_json).samples.length === 2 && JSON.parse(glu2.content_json).samples.every((s: any) => s.analyte === "GLUCOSE"));
  // Undo: blocked by the started one (saved by a person); once that's cleared, everything the batch made goes, the split ones too.
  check("6i. undo is refused while the started one stands", (await adminPost(`/api/admin/pt/api-import/${batchId}/undo`, { dryRun: false })).j?.code === "BATCH_IN_USE");
  sqlite.prepare("UPDATE pt_investigations SET updated_by_user_id = 0, updated_at = created_at WHERE id = ?").run(startedId);
  const udry = await adminPost(`/api/admin/pt/api-import/${batchId}/undo`, {});
  const udo = await adminPost(`/api/admin/pt/api-import/${batchId}/undo`, { dryRun: false });
  check("6j. then undo removes all 7 rows the batch made, the split ones included", udry.j?.would?.investigations === 7 && udo.s === 200 && udo.j.removed.investigations === 7
    && Number(one("SELECT COUNT(*) AS n FROM pt_investigations WHERE import_batch_id = ?", batchId).n) === 0, `${JSON.stringify(udry.j?.would)} ${JSON.stringify(udo.j)}`);
  finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
