// tests/integration/run-schedules.test.ts
//
// STANDING integration test for B14f part 1: the printed VeritaCheck run schedule (client/src/lib/runSchedule.ts,
// server/runSchedulePdf.ts, GET /api/labs/:labId/veritacheck/run-schedule/pdf). Boots the REAL routes on a throwaway SQLite DB
// (made-up labs and people only) and proves:
//   1. Before: the product held only Run Study's minimums and the package's "Recommended:" words; no study type had a schedule, and
//      the route answers for every type that has one now.
//   2. Every schedule printed at the product's recommendation matches it (days, runs, levels, replicates or samples, the rows) and
//      prints no warning; below Run Study's minimum it prints the red warning, between that and the recommendation the amber one.
//   3. A change to days and runs recalculates the printed rows; inputs out of the form's bounds are clamped; a design too large to
//      list is refused.
//   4. The page: the lab's name and CLIA from the live record (or "Not on file"), the footer, where each count comes from, no
//      signature line, no CLSI text.
//   5. Reach: any member of the lab prints one (editor, view-only seat, Staff login, Veritas support while the lab allows it); signed
//      out, another lab's owner, and support in a lab that turned support off are refused. It writes no study and no audit row.
// PDF words are read with PyMuPDF (python -E). PDF_OUT=<dir> keeps the sample PDFs.
// Run: npm run test:run-schedules

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
}
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { SCHEDULE_KEYS, buildRunSchedule, recommendedInput, scheduleQuery } = await import("../../client/src/lib/runSchedule");
  const sqlite = (db as any).$client;

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "run-schedule-"));
  const keep = process.env.PDF_OUT || "";
  if (keep) fs.mkdirSync(keep, { recursive: true });
  const pdfText = (buf: Buffer, name: string, sample = false): string => {
    const file = path.join(work, name);
    fs.writeFileSync(file, buf);
    if (keep && sample) fs.copyFileSync(file, path.join(keep, name));
    const out = execFileSync("python", ["-E", "-c",
      "import sys, json, fitz\nsys.stdout.reconfigure(encoding='utf-8')\nprint(json.dumps([p.get_text() for p in fitz.open(sys.argv[1])]))", file]).toString("utf-8");
    return flat((JSON.parse(out) as string[]).join(" "));
  };

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const ADMIN = process.env.ADMIN_SECRET!;
  const PW = ["Sched", "ule", "77!"].join("-");
  const now = new Date().toISOString();
  const stamp = Date.now();
  const call = async (method: string, p: string, body?: unknown, token?: string, lab?: number) => {
    const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(lab ? { "X-Active-Lab-Id": String(lab) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json: any = {};
    try { json = JSON.parse(buf.toString("utf-8")); } catch { /* a PDF */ }
    return { status: r.status, type: r.headers.get("content-type") || "", disposition: r.headers.get("content-disposition") || "", buf, body: json };
  };
  const mkLab = async (tag: string) => {
    const email = `rs-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag.toUpperCase()}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Schedule Lab ${tag.toUpperCase()}`, plan: "hospital" });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { email, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string, labId: prov.body.labId as number, userId };
  };
  const addPerson = async (lab: { labId: number; userId: number }, tag: string, kind: "editor" | "viewer" | "staff" | "member", name: string) => {
    const email = `rs-${tag}-${stamp}@example.com`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name, hipaa_acknowledged: true });
    const userId = Number(reg.body.user?.id ?? reg.body.id);
    sqlite.prepare("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?, ?, 'staff', 'active', 1, ?, ?, ?)").run(lab.labId, userId, now, now, now);
    sqlite.prepare("UPDATE users SET lab_id = ? WHERE id = ?").run(lab.labId, userId);
    if (kind === "staff") {
      const sl = Number(sqlite.prepare("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up', '99D0000002', ?, ?, ?)").run(lab.userId, lab.labId, now, now).lastInsertRowid);
      const emp = Number(sqlite.prepare("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Made', 'active', ?, ?)").run(sl, lab.labId, lab.userId, tag, now, now).lastInsertRowid);
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, status, seat_type, lab_id, staff_employee_id, permissions, invited_at, accepted_at) VALUES (?, ?, ?, 'active', 'staff_portal', ?, ?, '{"mode":"view_all"}', ?, ?)`).run(lab.userId, email, userId, lab.labId, emp, now, now);
    } else if (kind === "editor" || kind === "viewer") {
      sqlite.prepare(`INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, permissions, invite_token, lab_id, seat_type) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`)
        .run(lab.userId, email, userId, now, now, kind === "editor" ? '{"mode":"edit_all"}' : '{"mode":"view_all"}', `rs-${tag}-${stamp}`, lab.labId, kind === "editor" ? "active" : "view_only");
    }
    sqlite.prepare("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?").run(userId);
    return { userId, name, token: (await call("POST", "/api/auth/login", { email, password: PW })).body.token as string };
  };

  try {
    const A = await mkLab("a"), B = await mkLab("b");
    sqlite.prepare("UPDATE labs SET is_demo = 0, clia_number = ? WHERE id = ?").run("99D7700001", A.labId);
    sqlite.prepare("UPDATE labs SET is_demo = 0, clia_number = NULL WHERE id = ?").run(B.labId);
    const editor = await addPerson(A, "editor", "editor", "Edie Editor");
    const viewer = await addPerson(A, "viewer", "viewer", "Vic Viewer");
    const staff = await addPerson(A, "staff", "staff", "Stan Stafford");
    const support = await addPerson(B, "support", "member", "Sam Support");
    sqlite.prepare("UPDATE users SET vls_support = 1 WHERE id = ?").run(support.userId);
    const R = (labId: number, q: string) => `/api/labs/${labId}/veritacheck/run-schedule/pdf?${q}`;
    const before = { studies: (sqlite.prepare("SELECT COUNT(*) AS n FROM studies").get() as any).n, audit: (sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as any).n };

    // ── 1. Before / the route ──
    const none = await call("GET", R(A.labId, "schedule=carryover"), undefined, A.token);
    check("1. carryover has no schedule (it loads its own sequence): 400 NO_SCHEDULE", none.status === 400 && none.body.code === "NO_SCHEDULE");
    const blank = await call("GET", R(A.labId, ""), undefined, A.token);
    check("1. no schedule named: 400", blank.status === 400);

    // ── 2. Every schedule at the recommendation, and below it ──
    for (const key of SCHEDULE_KEYS) {
      const rec = recommendedInput(key);
      const s = buildRunSchedule(key, rec);
      const sample = ["precision_advanced", "sensitivity_establishment"].includes(key);
      const got = await call("GET", R(A.labId, scheduleQuery(key, rec, "Glucose")), undefined, A.token);
      const text = got.status === 200 ? pdfText(got.buf, `B14f_Run_Schedule_${key}.pdf`, sample) : "";
      const rowsOk = s.rows.every((r) => text.includes(r.item));
      check(`2. ${key}: prints at the recommendation (${s.summary}) with its rows and no warning`, got.status === 200 && /application\/pdf/.test(got.type)
        && text.includes(flat(s.summary)) && text.includes(s.title) && rowsOk && !/is fewer than|too few to run the study/.test(text), `${got.status} ${text.slice(0, 300)}`);
      // Below Run Study's minimum: the smallest count the field takes.
      const low = buildRunSchedule(key, { ...rec, total: 1, perRun: 1, levels: 1, days: 1 });
      const red = low.warnings.filter((w) => w.severity === "run_study");
      if (red.length) {
        const g2 = await call("GET", R(A.labId, scheduleQuery(key, low.input)), undefined, A.token);
        const t2 = g2.status === 200 ? pdfText(g2.buf, `low_${key}.pdf`) : "";
        check(`2. ${key}: below Run Study's minimum prints the red warning (${red[0].text})`, g2.status === 200 && red.every((w) => t2.includes(flat(w.text))), t2.slice(0, 400));
      }
    }
    // Amber: between Run Study and the recommendation.
    const rr3 = buildRunSchedule("reportable_range", { levels: 3 });
    const gRr = await call("GET", R(A.labId, scheduleQuery("reportable_range", rr3.input, "Glucose")), undefined, A.token);
    const tRr = pdfText(gRr.buf, "B14f_Run_Schedule_reportable_range_3_levels.pdf", true);
    check("2. reportable range at 3 levels prints the amber warning naming the package's 5-7 levels", gRr.status === 200 && tRr.includes("3 levels is fewer than the 5 levels the product recommends (Instrument Verification package, Reportable Range)")
      && tRr.includes('"5-7 levels spanning low to high"'), tRr.slice(0, 500));
    const p3 = await call("GET", R(A.labId, "schedule=precision_simple&days=3&runsPerDay=1&levels=2&perRun=5"), undefined, A.token);
    const tP3 = pdfText(p3.buf, "precision_3_days.pdf");
    check("2. precision over 3 days prints both amber warnings (days, and 15 of the 25 per level)", tP3.includes("3 days is fewer than the 5 days the product recommends") && tP3.includes("15 replicates per level is fewer than the 25 replicates per level"));

    // ── 3. Recalculation, clamping, too large ──
    const mc = buildRunSchedule("method_comparison", { days: 5, runsPerDay: 2 });
    const gMc = await call("GET", R(A.labId, scheduleQuery("method_comparison", mc.input, "Glucose")), undefined, A.token);
    const tMc = pdfText(gMc.buf, "B14f_Run_Schedule_method_comparison_5_days_2_runs.pdf", true);
    check("3. method comparison over 5 days x 2 runs: 4 samples a run, samples 1 to 4 ... 37 to 40", gMc.status === 200 && tMc.includes("Samples 1 to 4") && tMc.includes("Samples 37 to 40") && tMc.includes("5 days, 2 runs a day: 40 samples in all.")
      && mc.rows.length === 10, tMc.slice(0, 400));
    check("3. the file is named for the schedule and the test", /VeritaCheck_Run_Schedule_Correlation_Method_Comparison_Glucose_\d{4}-\d{2}-\d{2}\.pdf/.test(gMc.disposition), gMc.disposition);
    const clamp = await call("GET", R(A.labId, "schedule=precision_advanced&days=999&runsPerDay=9&levels=9&perRun=99"), undefined, A.token);
    const tClamp = pdfText(clamp.buf, "clamp.pdf");
    check("3. inputs beyond the form's bounds are clamped (20 days, 3 runs, 3 levels, 5 replicates a run)", clamp.status === 200 && tClamp.includes("20 days, 3 runs a day, 3 levels, 5 replicates a run: 300 replicates per level, 900 in all."), tClamp.slice(0, 300));
    const huge = await call("GET", R(A.labId, "schedule=linearity&days=20&runsPerDay=3&levels=40&total=500"), undefined, A.token);
    check("3. a design too large to list is refused: 400 TOO_LARGE", huge.status === 400 && huge.body.code === "TOO_LARGE");

    // ── 4. The page ──
    const tPrec = pdfText((await call("GET", R(A.labId, scheduleQuery("precision_advanced", recommendedInput("precision_advanced"), "Glucose")), undefined, A.token)).buf, "page.pdf");
    check("4. the lab's name and CLIA from the live record, the test, the footer", tPrec.includes("Schedule Lab A") && tPrec.includes("CLIA: 99D7700001") && tPrec.includes("Test: Glucose")
      && tPrec.includes("VeritaAssure® | VeritaCheck® | Confidential, For Internal Lab Use Only") && /Page 1 of \d/.test(tPrec), tPrec.slice(0, 400));
    check("4. where the counts come from, in the product's words", tPrec.includes('Instrument Verification package, Precision: "5 days x 5 replicates at two or more concentrations"') && tPrec.includes("Run Study's minimums are the VeritaCheck® study form's own"));
    check("4. no signature line, no CLSI text, no em or en dash", !/signature|signed by/i.test(tPrec) && !/CLSI|EP\d/.test(tPrec) && !new RegExp("[\\u2013\\u2014]").test(tPrec));
    const meta = execFileSync("python", ["-E", "-c", "import sys, fitz\nprint(fitz.open(sys.argv[1]).metadata.get('author'))", path.join(work, "page.pdf")]).toString("utf-8").trim();
    check("4. author metadata Perplexity Computer", meta === "Perplexity Computer", meta);
    const bPdf = await call("GET", R(B.labId, "schedule=lot_to_lot"), undefined, B.token);
    check("4. a lab with no CLIA on file says so", pdfText(bPdf.buf, "b.pdf").includes("CLIA: Not on file. Enter it in account settings."));
    const esc = await call("GET", R(A.labId, `schedule=ref_interval&testName=${encodeURIComponent("<b>Na</b> & K")}`), undefined, A.token);
    check("4. the typed test name prints as text", esc.status === 200 && pdfText(esc.buf, "esc.pdf").includes("Test: <b>Na</b> & K"));

    // ── 5. Reach ──
    const q = scheduleQuery("lot_to_lot", recommendedInput("lot_to_lot"));
    const who = await Promise.all([editor, viewer, staff].map((u) => call("GET", R(A.labId, q), undefined, u.token)));
    check("5. an editor, a view-only seat and a Staff login of the lab print one", who.every((r) => r.status === 200 && /application\/pdf/.test(r.type)), who.map((r) => r.status).join(","));
    const sup = await call("GET", R(A.labId, q), undefined, support.token);
    check("5. Veritas support prints one while the lab allows support (it is a plan, not a signature)", sup.status === 200, String(sup.status));
    const out = await call("GET", R(A.labId, q), undefined, B.token);
    const anon = await call("GET", R(A.labId, q));
    check("5. another lab's owner 403, signed out 401", out.status === 403 && anon.status === 401, `${out.status} ${anon.status}`);
    sqlite.prepare("UPDATE labs SET vls_support_access = 0 WHERE id = ?").run(A.labId);
    const supOff = await call("GET", R(A.labId, q), undefined, support.token);
    check("5. support in a lab that turned support access off: 403", supOff.status === 403, String(supOff.status));
    sqlite.prepare("UPDATE labs SET vls_support_access = 1 WHERE id = ?").run(A.labId);
    const after = { studies: (sqlite.prepare("SELECT COUNT(*) AS n FROM studies").get() as any).n, audit: (sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as any).n };
    check("5. printing schedules wrote no study and no audit row", after.studies === before.studies && after.audit === before.audit, JSON.stringify({ before, after }));
  } finally {
    server.close();
    try { const { getBrowser } = await import("../../server/pdfReport"); await (await getBrowser()).close(); } catch { /* none open */ }
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
