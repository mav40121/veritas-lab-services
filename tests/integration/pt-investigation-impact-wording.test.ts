// tests/integration/pt-investigation-impact-wording.test.ts
//
// The PT investigation's patient impact question (Michael 2026-12-29, REQ-208: "PT investigation wording (Changes: every lab): 1";
// Johnson's ask on the Lifepoint pilot call). Investigations opened from then on ask "Could patient results be impacted?"; every one
// opened before keeps "Were patient results impacted?", on the screen (the view's impact_wording), in its PDF and in the list of
// what is still to fill, so an answer keeps the meaning it was given under. The wording is stored on the row
// (pt_investigations.patient_impact_wording: 'could', or NULL for the original), never inferred from a date.
// Boots the REAL routes on a scratch SQLite file with made-up labs, people and PT results only. It pins:
//   1. a new investigation: stored 'could'; the view, the missing list, the sign refusal and the printout ask the new question
//   2. one already on file (NULL, as the ALTER leaves every row from before): the view, the missing list, the sign refusal and the
//      printout ask the original; a save keeps its question and its Yes/No answer; a row written in the old shape, today, reads as
//      the original too (no date rule)
//   3. grouping: two new ones make a grouped one with the new question; one opened before in the group keeps the original question
//      (adding it to a grouped one moves the grouped one back to it, and a new grouped one made with it asks it); ungrouping gives
//      each its own question back
//   4. the import's split keeps the question of the investigation it replaces (ptInvRowFor's wording); a new one gets the new question
//   5. the shared rule: only 'could' is the new question; NULL and anything else is the original
//   6. GET /api/admin/pt/investigation-wording-counts (header x-admin-secret only, read-only): counts of each question, in all and by
//      lab id, and with ?before= the rows made before a moment; refused without the secret; no names
// Run: npx tsx tests/integration/pt-investigation-impact-wording.test.ts (scratch DB_PATH)
import { inspectionWorld, type Login } from "./inspectionFixture";

const NEW_Q = "Could patient results be impacted?";
const OLD_Q = "Were patient results impacted?";
const NEW_PDF = "Could Patient Results Be Impacted:";
const OLD_PDF = "Were Patient Results Impacted:";

async function main() {
  const w = await inspectionWorld("ptword");
  const { A, call, check, one, seed, sqlite, finish, base, ADMIN } = w;
  const { OWNER, EDITOR } = w;
  const P = (rest: string, lab = A) => `/api/labs/${lab}/pt/${rest}`;
  const { buildPtInvestigationHTML } = await import("../../server/ptInvestigationPdf");
  const { ptInvRowFor } = await import("../../server/ptInvestigations");
  const S = await import("../../shared/ptInvestigation");

  // Made-up program and results: event 2026-S fails on Glucose, Sodium and Chloride; event 2026-T fails on Glucose.
  const prog = seed("pt_enrollments_v2", { user_id: OWNER.id, lab_id: A, vendor: "CAP", program_name: "Chemistry Core", pt_category: "General Chemistry", year_enrolled: 2026 });
  const rec = async (body: any) => (await call(EDITOR, "POST", P("results"), { enrollment_id: prog, event_date: "2026-05-04", event_id: "2026-S", ...body })).j.id;
  const glu = await rec({ analyte: "Glucose", your_result: 60, peer_mean: 120, acceptable_low: 108, acceptable_high: 132, pass_fail: "fail" });
  await rec({ analyte: "Sodium", your_result: 128, peer_mean: 145, acceptable_low: 141, acceptable_high: 149, pass_fail: "fail" });
  await rec({ analyte: "Chloride", your_result: 90, peer_mean: 104, acceptable_low: 99, acceptable_high: 109, pass_fail: "fail" });
  const tGlu = await rec({ event_id: "2026-T", analyte: "Glucose", your_result: 50, peer_mean: 100, acceptable_low: 90, acceptable_high: 110, pass_fail: "fail" });

  const get = async (id: number, who: Login = EDITOR) => (await call(who, "GET", P(`investigations/${id}`))).j;
  const save = (id: number, content: any) => call(EDITOR, "PUT", P(`investigations/${id}`), { content });
  const sign = (id: number) => call(OWNER, "POST", P(`investigations/${id}/sign`), { role: "investigator", typed_name: OWNER.name, password: "unused" });
  const group = (ids: number[]) => call(EDITOR, "POST", P("investigations/group"), { ids });
  const ungroup = (id: number) => call(EDITOR, "POST", P(`investigations/${id}/ungroup`), {});
  const stored = (id: number) => one("SELECT patient_impact_wording AS w FROM pt_investigations WHERE id = ?", id).w;
  const printed = (v: any) => buildPtInvestigationHTML(v, { labName: "Test Lab", clia: "00D0000000" });
  const asksNew = (v: any) => v.impact_wording === "could" && v.missing.includes(NEW_Q) && !v.missing.includes(OLD_Q);
  const asksOld = (v: any) => v.impact_wording === "were" && v.missing.includes(OLD_Q) && !v.missing.includes(NEW_Q);

  // ── 1. A new investigation ─────────────────────────────────────────────────
  const o = await call(EDITOR, "POST", P("investigations"), { result_id: glu });
  const opened = (o.j?.opened ?? []) as Array<{ id: number; analytes: string[] }>;
  const idOf = (a: string) => opened.find((x) => x.analytes[0] === a)?.id ?? 0;
  const g = idOf("Glucose"), n = idOf("Sodium"), c = idOf("Chloride");
  check("1a. opening stores the new question on each row", o.s === 201 && opened.length === 3 && [g, n, c].every((id) => id > 0 && stored(id) === "could"), `${o.s} ${o.text.slice(0, 200)}`);
  const gv = await get(g);
  check("1b. the screen's view and the missing list ask the new question", asksNew(gv), JSON.stringify({ w: gv.impact_wording, m: gv.missing }));
  const gHtml = printed(gv);
  check("1c. the printout asks the new question", gHtml.includes(NEW_PDF) && !gHtml.includes(OLD_PDF));
  const gSign = await sign(g);
  check("1d. an incomplete sign-off names the new question in what's missing", gSign.s === 409 && gSign.j?.code === "INCOMPLETE" && gSign.j.missing.includes(NEW_Q) && !gSign.j.missing.includes(OLD_Q), `${gSign.s} ${gSign.text.slice(0, 200)}`);

  // ── 2. One already on file ─────────────────────────────────────────────────
  // An investigation opened before 12/29/2026 has NULL (db.ts adds the column with no default and writes no value).
  const tOpen = await call(EDITOR, "POST", P("investigations"), { result_id: tGlu });
  const old = Number(tOpen.j?.id);
  sqlite.prepare("UPDATE pt_investigations SET patient_impact_wording = NULL WHERE id = ?").run(old);
  const ov = await get(old);
  check("2a. one on file reads the original question on the screen and in the missing list", asksOld(ov), JSON.stringify({ w: ov.impact_wording, m: ov.missing }));
  const oHtml = printed(ov);
  check("2b. its printout asks the original question", oHtml.includes(OLD_PDF) && !oHtml.includes(NEW_PDF));
  const oSign = await sign(old);
  check("2c. an incomplete sign-off names the original question", oSign.s === 409 && oSign.j?.code === "INCOMPLETE" && oSign.j.missing.includes(OLD_Q) && !oSign.j.missing.includes(NEW_Q));
  const sv = await save(old, { ...ov.content, patient_impact: "no", patient_impact_how: "QC in range before and after; patient runs showed no shift." });
  const after = await get(old);
  check("2d. a save keeps its question and stores the answer as given", sv.s === 200 && stored(old) === null && after.impact_wording === "were" && after.content.patient_impact === "no"
    && !after.missing.includes(OLD_Q) && printed(after).includes(OLD_PDF), `${sv.s} ${sv.text.slice(0, 200)}`);
  // A row written in the old shape today (no patient_impact_wording given) is the original: the question isn't read from a date.
  const raw = Number(sqlite.prepare("INSERT INTO pt_investigations (lab_id, result_ids_json, event_label, program_label, content_json, created_by_user_id, created_at, updated_at) VALUES (?, ?, '2026-T', 'Chemistry Core', '{}', ?, datetime('now'), datetime('now'))")
    .run(A, JSON.stringify([tGlu]), OWNER.id).lastInsertRowid);
  check("2e. a row with no wording on it, made today, reads as the original question", stored(raw) === null && asksOld(await get(raw)));

  // ── 3. Grouping ────────────────────────────────────────────────────────────
  const g1 = await group([g, n]);
  const G = Number(g1.j?.id);
  check("3a. grouping two new ones: the grouped one asks the new question", g1.s === 201 && stored(G) === "could" && asksNew(g1.j), `${g1.s} ${g1.text.slice(0, 200)}`);
  sqlite.prepare("UPDATE pt_investigations SET patient_impact_wording = NULL WHERE id = ?").run(c); // Chloride's, as if opened before
  const g2 = await group([G, c]);
  check("3b. adding one opened before moves the grouped one to the original question", g2.s === 200 && stored(G) === null && asksOld(g2.j), `${g2.s} ${g2.text.slice(0, 200)}`);
  const ug = await ungroup(G);
  check("3c. ungrouping gives each its own question back", ug.s === 200 && stored(g) === "could" && stored(n) === "could" && stored(c) === null
    && (await get(g)).impact_wording === "could" && (await get(c)).impact_wording === "were", `${ug.s} ${ug.text.slice(0, 200)}`);
  const g3 = await group([c, g]);
  const G3 = Number(g3.j?.id);
  check("3d. a new grouped one holding one opened before asks the original question", g3.s === 201 && G3 !== G && stored(G3) === null && asksOld(g3.j) && printed(g3.j).includes(OLD_PDF), `${g3.s} ${g3.text.slice(0, 200)}`);

  // ── 4. The import's rows ───────────────────────────────────────────────────
  const { ptEventOfResult } = await import("../../server/ptEvents");
  const ev = ptEventOfResult(sqlite, A, glu)!;
  const rowOpts = { labId: A, userId: 0, name: null, now: new Date().toISOString() };
  check("4a. a new row (the import's or a person's) asks the new question", ptInvRowFor(ev, "Glucose", rowOpts).patient_impact_wording === "could");
  check("4b. a split row keeps the question of the one it replaces", ptInvRowFor(ev, "Glucose", { ...rowOpts, splitFromId: 1, wording: null }).patient_impact_wording === null
    && ptInvRowFor(ev, "Glucose", { ...rowOpts, splitFromId: 1, wording: "could" }).patient_impact_wording === "could"
    && ptInvRowFor(ev, "Glucose", { ...rowOpts, splitFromId: 1, wording: "were" }).patient_impact_wording === null);

  // ── 5. The shared rule ─────────────────────────────────────────────────────
  check("5a. only 'could' is the new question", S.ptInvImpactWording("could") === "could" && [null, undefined, "", "were", "Could", 1].every((v) => S.ptInvImpactWording(v) === "were")
    && S.ptInvImpactQuestion("could") === NEW_Q && S.ptInvImpactQuestion(null) === OLD_Q && S.ptInvImpactQuestionPdf("could") + ":" === NEW_PDF && S.ptInvImpactQuestionPdf(null) + ":" === OLD_PDF);
  check("5b. a group asks the new question only when every one in it does", S.ptInvGroupWording(["could", "could"]) === "could" && S.ptInvGroupWording(["could", null]) === null && S.ptInvGroupWording([]) === null);
  check("5c. a new row's wording is the new question", S.PT_INV_IMPACT_WORDING_NEW === "could");

  // ── 6. The admin count (read-only) ─────────────────────────────────────────
  const adminGet = async (p: string, secret: string | null = ADMIN) => { const r = await fetch(base + p, { headers: secret ? { "x-admin-secret": secret } : {} }); let j: any = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
  const want = one(`SELECT COUNT(*) AS total, SUM(CASE WHEN patient_impact_wording = 'could' THEN 1 ELSE 0 END) AS could FROM pt_investigations`);
  const cnt = await adminGet("/api/admin/pt/investigation-wording-counts");
  check("6a. the count gives the original and the new question on file, in all and by lab", cnt.s === 200 && cnt.j.total === Number(want.total) && cnt.j.could === Number(want.could)
    && cnt.j.original === Number(want.total) - Number(want.could) && cnt.j.by_lab.some((l: any) => l.lab_id === A && l.total === Number(want.total)) && cnt.j.before === null, JSON.stringify(cnt.j));
  // Every row so far is "before" a moment after them; a moment before them all counts none.
  const later = await adminGet(`/api/admin/pt/investigation-wording-counts?before=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`);
  const earlier = await adminGet("/api/admin/pt/investigation-wording-counts?before=2000-01-01T00:00:00Z");
  check("6b. with before, it counts the rows made before that moment", later.j?.before?.total === Number(want.total) && earlier.j?.before?.total === 0, JSON.stringify({ l: later.j?.before, e: earlier.j?.before }));
  check("6c. no secret or a wrong one is refused; a bad time is refused", (await adminGet("/api/admin/pt/investigation-wording-counts", null)).s === 403
    && (await adminGet("/api/admin/pt/investigation-wording-counts", "wrong")).s === 403 && (await adminGet("/api/admin/pt/investigation-wording-counts?before=soon")).j?.code === "BAD_BEFORE");
  check("6d. it names nobody (counts and lab ids only)", !/name|email/i.test(JSON.stringify(cnt.j)));
  finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
