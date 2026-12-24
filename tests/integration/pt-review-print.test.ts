// tests/integration/pt-review-print.test.ts
//
// A VeritaPT event review printed for the laboratory or a surveyor (Michael 2026-12-23: "build and easy way to print the documented
// review or provide it to a surveyor"; server/ptReviews.ts, server/ptReviewPdf.ts). Boots the REAL routes on a scratch SQLite file
// with made-up labs, people and PT results only, renders the PDFs and reads their text with PyMuPDF. It pins:
//   1. one review: the lab's name and CLIA, the event, every result as reviewed with the evaluation it saw, who reviewed and when
//      (the lab's own day), the investigation it links, the director or designee review (or "Not yet recorded"), the CFR sentence,
//      the footer and the author, no em dash, all on page 1
//   2. where a review stands: changed since, or an earlier review of the event
//   3. the packet: every review of the events the filters show, newest event first, each on its own page, under a cover line with
//      the range and the counts; filters narrow it; nothing matching still prints
//   4. who reads it: a view-only seat does; a Staff login, another customer and another lab's review don't
// Run: npx tsx tests/integration/pt-review-print.test.ts (scratch DB_PATH; PDF_OUT=<dir> keeps the PDFs)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { inspectionWorld, type Login } from "./inspectionFixture";

async function main() {
  const w = await inspectionWorld("ptprint");
  const { A, X, call, check, one, seed, sqlite, finish } = w;
  const { OWNER, OTHER, EDITOR, VIEWER, STAFF } = w;
  const P = (rest: string, lab = A) => `/api/labs/${lab}/pt/${rest}`;
  sqlite.prepare("UPDATE labs SET clia_number = ? WHERE id = ?").run("00D0000001", A);
  const { labLocalDate, labTimeZoneById, labToday } = await import("../../server/dateLocal");
  const today = labToday(labTimeZoneById(sqlite, A));

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "ptprint-"));
  const keep = process.env.PDF_OUT || "";
  if (keep) fs.mkdirSync(keep, { recursive: true });
  const pdfOf = async (who: Login, url: string, name: string) => {
    const tk = await call(who, "GET", url);
    if (tk.s !== 200) return { s: tk.s, j: tk.j, pages: [] as string[], total: 0, meta: {} as any };
    const pdf = await call(who, "GET", `/api/pdf/${tk.j.token}`);
    const file = path.join(work, name);
    fs.writeFileSync(file, pdf.buf);
    if (keep) fs.copyFileSync(file, path.join(keep, name));
    const out = JSON.parse(execFileSync("python", ["-E", "-c", "import sys, json, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nd = fitz.open(sys.argv[1])\nprint(json.dumps({'pages': [p.get_text() for p in d], 'meta': d.metadata}))", file]).toString("utf-8"));
    // Every VeritaAssure PDF ends with its copyright and license page (pdfReport.ts applyLicenseToPuppeteer); the review's own pages come first.
    const pages = (out.pages as string[]).filter((p) => !p.trimStart().startsWith("Copyright and License Terms"));
    return { s: tk.s, j: tk.j, pages, total: (out.pages as string[]).length, meta: out.meta };
  };
  const flat = (s: string) => s.replace(/\s+/g, " ");

  // Made-up programs and results
  const prog = seed("pt_enrollments_v2", { user_id: OWNER.id, lab_id: A, vendor: "CAP", program_name: "Chemistry Core", pt_category: "General Chemistry", year_enrolled: 2026 });
  const heme = seed("pt_enrollments_v2", { user_id: OWNER.id, lab_id: A, vendor: "API", program_name: "Hematology", pt_category: "Hematology", year_enrolled: 2026 });
  const xProg = seed("pt_enrollments_v2", { user_id: OTHER.id, lab_id: X, vendor: "API", program_name: "Lab X Program", pt_category: "General Chemistry", year_enrolled: 2026 });
  const rec = (body: any, lab = A, who: Login = EDITOR) => call(who, "POST", P("results", lab), body);
  const glu = (await rec({ enrollment_id: prog, event_date: "2026-03-02", event_id: "2026-B", analyte: "Glucose", your_result: 130, peer_mean: 100, peer_sd: 5, acceptable_low: 90, acceptable_high: 110, pass_fail: "fail" })).j.id;
  await rec({ enrollment_id: prog, event_date: "2026-03-02", event_id: "2026-B", analyte: "Sodium", your_result: 140, peer_mean: 139, peer_sd: 2, acceptable_low: 135, acceptable_high: 143, pass_fail: "pass" });
  const cell = (await rec({ enrollment_id: heme, event_date: "2026-06-01", event_id: "BCI-1", analyte: "Blood cell identification", pass_fail: "ungraded", ungraded_reason: "educational" })).j.id;
  const k = (await rec({ enrollment_id: prog, event_date: "2026-09-10", event_id: "2026-C", analyte: "Potassium", your_result: 4.1, peer_mean: 4.0, peer_sd: 0.1, acceptable_low: 3.6, acceptable_high: 4.4, pass_fail: "pass" })).j.id;
  const xRes = (await call(OTHER, "POST", P("results", X), { enrollment_id: xProg, event_date: "2026-03-02", event_id: "X-1", analyte: "Glucose", pass_fail: "pass" })).j.id;

  // The laboratory's own evaluation of the educational challenge, then the reviews
  const ev = await call(EDITOR, "POST", P(`results/${cell}/evaluations`), { method: "peer_group", acceptance_criteria: "Matches the intended response", result_summary: "Atypical lymphocyte, as intended", conclusion: "pass", performed_date: today });
  const inv = Number((await call(EDITOR, "POST", P("investigations"), { result_id: glu })).j?.id);
  const review = async (resultId: number, extra: any = {}, lab = A, who: Login = EDITOR) => {
    const d = (await call(who, "GET", P(`events/${resultId}`, lab))).j;
    return call(who, "POST", P("event-reviews", lab), { result_id: resultId, review_token: d?.review_token, corrective_action_ids: [], finding_ids: [], investigation_ids: [], notes: "Reviewed with the bench lead.", ...extra });
  };
  const rGlu = await review(glu, { investigation_ids: [inv] });
  const rCell = await review(cell);
  const dir = await call(EDITOR, "POST", P(`event-reviews/${rCell.j?.id}/director-review`), {});
  const rK1 = await review(k);
  const rK2 = await review(k, { notes: "Second look." }); // a later review of the same event
  const rX = await review(xRes, {}, X, OTHER);
  check("0a. the made-up reviews are recorded", ev.s === 201 && rGlu.s === 201 && rCell.s === 201 && dir.s === 200 && rK1.s === 201 && rK2.s === 201 && rX.s === 201,
    `${ev.s} ${rGlu.s} ${rGlu.text.slice(0, 120)} ${rCell.s} ${dir.s} ${rK1.s} ${rK2.s} ${rX.s}`);

  // ── 1. One review ─────────────────────────────────────────────────────────
  const g = await pdfOf(EDITOR, P(`event-reviews/${rGlu.j.id}/pdf`), "review-glucose.pdf");
  const p1 = flat(g.pages[0] ?? "");
  const reviewedAt = one("SELECT reviewed_at FROM pt_event_reviews WHERE id = ?", rGlu.j.id).reviewed_at;
  check("1a. it prints on one page (then the standard license page), a PDF token in the answer", g.s === 200 && /\.pdf$/.test(g.j?.filename || "") && g.pages.length === 1 && g.total === 2, `${g.s} ${JSON.stringify(g.j).slice(0, 160)} pages ${g.pages.length}/${g.total}`);
  check("1b. the lab's name and CLIA are in the header", p1.includes("Made-up Lab A") && p1.includes("CLIA: 00D0000001"), p1.slice(0, 200));
  check("1c. the event and every result as reviewed", p1.includes("PROFICIENCY TESTING EVENT REVIEW") && p1.includes("CAP Chemistry Core") && p1.includes("2026-B") && p1.includes("2026-03-02")
    && p1.includes("Glucose") && p1.includes("Unacceptable") && p1.includes("130") && p1.includes("90 - 110") && p1.includes("Sodium") && p1.includes("Acceptable"), p1);
  check("1d. who reviewed, on the lab's own day, with the notes", p1.includes("Reviewed by Ed Editor") && p1.includes(labLocalDate(reviewedAt, false, labTimeZoneById(sqlite, A))) && p1.includes("Reviewed with the bench lead."), p1);
  // Since 2026-12-24 a linked investigation prints the analytes it holds (one per failing analyte, or a grouped one).
  check("1e. the investigation it links, with its analytes and state", new RegExp(`PT investigation #${inv} of Glucose \\(In progress\\)`).test(p1), p1);
  check("1f. the director or designee review on page 1: not yet recorded", p1.includes("LABORATORY DIRECTOR OR DESIGNEE REVIEW") && p1.includes("Not yet recorded."), p1);
  check("1g. the CFR sentence and the closing line", p1.includes("42 CFR §493.1236(a)") && p1.includes("Final approval and clinical determination must be made by the laboratory medical director or designee."), p1);
  check("1h. the footer, the page number and the author", p1.includes("VeritaAssure® | VeritaPT™ | Confidential - For Internal Lab Use Only") && p1.includes("Page 1 of 2") && g.meta?.author === "Perplexity Computer", `${g.meta?.author} ${p1.slice(-200)}`);
  check("1i. no em dash anywhere", !g.pages.join("").includes("\u2014"));
  const c = await pdfOf(EDITOR, P(`event-reviews/${rCell.j.id}/pdf`), "review-educational.pdf");
  const c1 = flat(c.pages[0] ?? "");
  const dirAt = one("SELECT director_reviewed_at FROM pt_event_reviews WHERE id = ?", rCell.j.id).director_reviewed_at;
  check("1j. an ungraded result prints why, with the laboratory's evaluation it saw", c1.includes("Ungraded") && c1.includes("Educational challenge") && c1.includes("Acceptable, " + today) && c1.includes("Matches the intended response") && c1.includes("Atypical lymphocyte, as intended. Recorded by"), c1);
  check("1k. the director or designee review, recorded: who and the lab's day, and that it is not an electronic signature", c1.includes("Recorded by Ed Editor") && c1.includes(labLocalDate(dirAt, false, labTimeZoneById(sqlite, A))) && c1.includes("Not an electronic signature."), c1);
  check("1l. a review that is the event's current one says so", c1.includes("This is the event's current review"), c1);
  sqlite.prepare("UPDATE labs SET clia_number = NULL WHERE id = ?").run(A);
  const noClia = await pdfOf(EDITOR, P(`event-reviews/${rCell.j.id}/pdf`), "review-no-clia.pdf");
  check("1m. no CLIA on file prints the account-settings line", flat(noClia.pages[0] ?? "").includes("CLIA: Not on file - enter in account settings"));
  sqlite.prepare("UPDATE labs SET clia_number = ? WHERE id = ?").run("00D0000001", A);

  // ── 2. Where a review stands ──────────────────────────────────────────────
  const early = await pdfOf(EDITOR, P(`event-reviews/${rK1.j.id}/pdf`), "review-earlier.pdf");
  check("2a. an earlier review of the event says a later one is on file", flat(early.pages[0] ?? "").includes("A later review of this event is on file."));
  await call(EDITOR, "PUT", P(`results/${k}`), { enrollment_id: prog, event_date: "2026-09-10", event_id: "2026-C", analyte: "Potassium", your_result: 4.2, peer_mean: 4.0, peer_sd: 0.1, acceptable_low: 3.6, acceptable_high: 4.4, pass_fail: "pass" });
  const changed = await pdfOf(EDITOR, P(`event-reviews/${rK2.j.id}/pdf`), "review-changed.pdf");
  const ch1 = flat(changed.pages[0] ?? "");
  check("2b. a result changed after the review: it says so, and prints what the review saw", ch1.includes("added, changed or evaluated after this review") && ch1.includes("4.1") && !ch1.includes("4.2 "), ch1);

  // ── 3. The packet ─────────────────────────────────────────────────────────
  const all = await pdfOf(EDITOR, P("event-reviews/pdf"), "reviews-all.pdf");
  const titles = all.pages.map((p) => (p.match(/PROFICIENCY TESTING EVENT REVIEW/g) || []).length);
  check("3a. every review, each starting its own page", all.s === 200 && all.j?.count === 4 && all.pages.length === 4 && titles.every((n) => n === 1), `${all.s} count ${all.j?.count} pages ${all.pages.length} ${titles}`);
  check("3b. a cover line with the range and the counts on the first page", flat(all.pages[0] ?? "").includes("event dates any to any, all programs. 4 reviews of 3 events."), flat(all.pages[0] ?? "").slice(0, 300));
  const order = all.pages.map((p) => (p.includes("2026-C") ? "C" : p.includes("BCI-1") ? "BCI" : p.includes("2026-B") ? "B" : "?")).join(",");
  check("3c. newest event first, an event's reviews newest first", order === "C,C,BCI,B" && flat(all.pages[0]).includes("Second look."), order);
  const ranged = await pdfOf(EDITOR, `${P("event-reviews/pdf")}?from=2026-05-01&to=2026-08-31`, "reviews-range.pdf");
  check("3d. the date filter narrows it and the cover says the range", ranged.j?.count === 1 && flat(ranged.pages[0] ?? "").includes("event dates 2026-05-01 to 2026-08-31") && flat(ranged.pages[0]).includes("BCI-1"), `${ranged.j?.count}`);
  const progKey = (await call(EDITOR, "GET", P("events"))).j?.programs?.find((p: any) => /Hematology/.test(p.label))?.key;
  const byProg = await pdfOf(EDITOR, `${P("event-reviews/pdf")}?program=${encodeURIComponent(progKey)}`, "reviews-program.pdf");
  check("3e. the program filter narrows it and the cover names the program", byProg.j?.count === 1 && flat(byProg.pages[0] ?? "").includes("API Hematology"), `${progKey} ${byProg.j?.count}`);
  const none = await pdfOf(EDITOR, `${P("event-reviews/pdf")}?from=2030-01-01`, "reviews-none.pdf");
  check("3f. nothing matching still prints, and says so", none.s === 200 && none.j?.count === 0 && flat(none.pages[0] ?? "").includes("No event reviews match."));
  check("3g. no other lab's review in the packet", !all.pages.join("").includes("X-1"));

  // ── 4. Who reads it ───────────────────────────────────────────────────────
  check("4a. a view-only seat prints it", (await call(VIEWER, "GET", P(`event-reviews/${rGlu.j.id}/pdf`))).s === 200 && (await call(VIEWER, "GET", P("event-reviews/pdf"))).s === 200);
  const st1 = await call(STAFF, "GET", P(`event-reviews/${rGlu.j.id}/pdf`)), st2 = await call(STAFF, "GET", P("event-reviews/pdf"));
  check("4b. a Staff login prints none", st1.s === 403 && st1.j?.code === "STAFF_OWN_ONLY" && st2.s === 403 && st2.j?.code === "STAFF_OWN_ONLY", `${st1.s} ${st2.s}`);
  check("4c. another lab's review isn't found from this lab", (await call(EDITOR, "GET", P(`event-reviews/${rX.j.id}/pdf`))).s === 404);
  check("4d. another customer can't print this lab's", (await call(OTHER, "GET", P(`event-reviews/${rGlu.j.id}/pdf`))).s === 403);
  finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
