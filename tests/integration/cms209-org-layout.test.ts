// tests/integration/cms209-org-layout.test.ts
//
// The CMS 209 layout per organization (Michael 2026-12-24: "match their 209 to the email layout", for Lifepoint Health;
// CLAUDE.md "Client asks: who this changes", sort 2). organizations.cms209_layout = 'per_position' gives that organization's
// labs one line per CLIA position (#2095); NULL, the default, keeps one line per person (#2097) for every other lab.
// Boots the REAL routes on a scratch DB with made-up people in three labs: A in organization X, B in organization Y, C in none.
//   1. before anything is set, all three labs read per_person
//   2. the admin route (x-admin-secret only): refused without the secret, a bad layout and an unknown organization are
//      refused, a dry run writes nothing, an apply without the dry run's lab count is 409, an apply stores it, reads back
//      and writes one audit row as user 0; per_person is stored as NULL
//   3. after: lab A prints per_position, line for line #2095's; labs B and C print per_person, line for line what main
//      prints (the same lines as a call with no layout, and the hardcoded per-person lines)
//   4. both PDF routes: lab A's roster takes two form sheets (19 lines), B's and C's one (10 lines), plus the specialty page
//   5. setting it back to null returns lab A to per_person
// Run: npm run test:cms209-org-layout
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";

(globalThis as any).require ??= createRequire(import.meta.url);

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

async function main() {
  const { db } = await import("../../server/db");
  const { registerRoutes } = await import("../../server/routes");
  const { cms209Roster } = await import("../../server/cms209Roster");
  const { cms209LayoutForLab } = await import("../../server/cms209Layout");
  const { cms209Model } = await import("../../server/pdfReport");
  const { PDFDocument } = await import("pdf-lib");
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET || "test-admin-secret";
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const stamp = Date.now();
  const call = async (method: string, path: string, body: unknown, token?: string, headers: Record<string, string> = {}) => {
    const h: Record<string, string> = { "Content-Type": "application/json", ...headers };
    if (token) h.Authorization = `Bearer ${token}`;
    const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let j: any = {}; try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { s: r.status, j, text };
  };
  const code = (r: any) => {
    const p = [r.ld && "LD", r.cc && "CC", r.tc && `TC${r.tc}`, r.ts && `TS${r.ts}`, r.gs && "GS", r.tp && "TP", r.ctGs && "CT/GS", r.ct && "CT"].filter(Boolean);
    return `${p.join("+") || "-"}|${r.mh}|${r.name}`;
  };

  // One made-up lab with the same made-up roster. Returns its lab id and owner token.
  const makeLab = async (tag: string) => {
    const email = `c209org-${tag}-${stamp}@example.test`;
    const token = (await call("POST", "/api/auth/register", { email, password: "Testpass123", name: `Made Up Owner ${tag}`, hipaa_acknowledged: true })).j.token as string;
    const labId = Number((await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName: `Made-up 209 Lab ${tag}`, plan: "hospital" })).j.labId);
    const L = `/api/labs/${labId}`;
    await call("POST", `${L}/staff/lab`, { labName: `Made-up 209 Lab ${tag}`, cliaNumber: "11D7654321", accreditationBody: "CLIA_ONLY", complexity: "high" }, token);
    const add = async (last: string, mh: string, roles: { role: string; specialtyNumber?: number | null }[]) => {
      const r = await call("POST", `${L}/staff/employees`, { title: "Made-up Tech", highestComplexity: mh, performsTesting: true, hireDate: "2019-03-01", lastName: last, firstName: "Made", roles: roles.map((x) => ({ specialtyNumber: null, ...x })) }, token);
      if (r.s !== 200 && r.s !== 201) throw new Error(`add ${last}: ${r.s} ${r.text.slice(0, 200)}`);
    };
    await add("Director", "H", [{ role: "LD" }, { role: "CC" }, { role: "TS", specialtyNumber: 7 }]);
    await add("Tech", "H", [{ role: "TC", specialtyNumber: 7 }, { role: "TC", specialtyNumber: 8 }, { role: "TS", specialtyNumber: 8 }, { role: "GS" }, { role: "TP" }]);
    await add("Dale", "H", [{ role: "TC", specialtyNumber: 9 }, { role: "TS", specialtyNumber: 9 }, { role: "GS" }, { role: "TP" }]);
    await add("Frost", "M", [{ role: "TC", specialtyNumber: 3 }, { role: "TC", specialtyNumber: 4 }]);
    await add("Kemp", "H", [{ role: "CT" }, { role: "CT_GS" }]);
    for (const n of ["A", "B", "C"]) await add(`Bench${n}`, "H", [{ role: "TP" }]);
    sqlite.prepare("UPDATE labs SET medical_director_name = ? WHERE id = ?").run("Made Director", labId);
    return { labId, token };
  };
  const linesOf = (labId: number, layout?: any) => {
    const md = (sqlite.prepare("SELECT medical_director_name FROM labs WHERE id = ?").get(labId) as any)?.medical_director_name ?? null;
    const input: any = { lab: {}, employees: cms209Roster(sqlite, "tier2_lab_id", labId).listed, specialties: {}, medicalDirectorName: md };
    if (layout !== undefined) input.layout = layout;
    return cms209Model(input).blocks.flat().map(code);
  };

  // #2097 (per person, what main prints) and #2095 (per position) for this roster, in print order: the director first,
  // then last name, first name.
  const PER_PERSON = [
    "LD+CC+TS7|H|Director, Made",
    "TP|H|BenchA, Made", "TP|H|BenchB, Made", "TP|H|BenchC, Made",
    "TC9+TS9+GS+TP|H|Dale, Made",
    "TC3|M|Frost, Made", "TC4|M|",
    "CT/GS+CT|H|Kemp, Made",
    "TC7+GS+TP|H|Tech, Made", "TC8+TS8|H|",
  ];
  const PER_POSITION = [
    "LD|H|Director, Made", "CC|H|", "TS7|H|",
    "TP|H|BenchA, Made", "TP|H|BenchB, Made", "TP|H|BenchC, Made",
    "TC9|H|Dale, Made", "TS9|H|", "GS|H|", "TP|H|",
    "TC3|M|Frost, Made", "TC4|M|",
    "CT/GS|H|Kemp, Made", "CT|H|",
    "TC7|H|Tech, Made", "TC8|H|", "TS8|H|", "GS|H|", "TP|H|",
  ];

  try {
    const A = await makeLab("A"), B = await makeLab("B"), C = await makeLab("C");
    const now = new Date().toISOString();
    const orgX = Number(sqlite.prepare("INSERT INTO organizations (name, created_at, updated_at) VALUES (?, ?, ?)").run(`Made-up System X ${stamp}`, now, now).lastInsertRowid);
    const orgY = Number(sqlite.prepare("INSERT INTO organizations (name, created_at, updated_at) VALUES (?, ?, ?)").run(`Made-up System Y ${stamp}`, now, now).lastInsertRowid);
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id = ?").run(orgX, A.labId);
    sqlite.prepare("UPDATE labs SET organization_id = ? WHERE id = ?").run(orgY, B.labId);

    // 1. before
    check("1. before anything is set, labs A, B and C all read per_person",
      [A, B, C].every((l) => cms209LayoutForLab(sqlite, l.labId) === "per_person") && cms209LayoutForLab(sqlite, null) === "per_person");
    const linesBefore = { A: linesOf(A.labId, cms209LayoutForLab(sqlite, A.labId)), B: linesOf(B.labId), C: linesOf(C.labId) };
    check("1b. before: every lab prints main's per-person lines", [linesBefore.A, linesBefore.B, linesBefore.C].every((l) => JSON.stringify(l) === JSON.stringify(PER_PERSON)), JSON.stringify(linesBefore.A));

    // 2. the admin route
    const P = (id: number) => `/api/admin/organizations/${id}/cms209-layout`;
    const auditCount = () => (sqlite.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'cms209_layout'").get() as any).n as number;
    const stored = (id: number) => (sqlite.prepare("SELECT cms209_layout FROM organizations WHERE id = ?").get(id) as any)?.cms209_layout ?? null;
    const a0 = auditCount();
    const noSecret = await call("POST", P(orgX), { layout: "per_position", dryRun: false, expectedLabs: 1 });
    const wrongSecret = await call("POST", P(orgX), { layout: "per_position", dryRun: false, expectedLabs: 1 }, undefined, { "x-admin-secret": "wrong" });
    const ownerTry = await call("POST", P(orgX), { layout: "per_position", dryRun: false, expectedLabs: 1 }, A.token);
    check("2a. no secret, a wrong secret, or a customer's sign-in: 403, nothing stored", noSecret.s === 403 && wrongSecret.s === 403 && ownerTry.s === 403 && stored(orgX) === null, `${noSecret.s} ${wrongSecret.s} ${ownerTry.s}`);
    const bad = await call("POST", P(orgX), { layout: "one_line" }, undefined, { "x-admin-secret": ADMIN });
    const missing = await call("POST", P(orgX), {}, undefined, { "x-admin-secret": ADMIN });
    check("2b. an unknown layout or none at all: 400 LAYOUT_INVALID", bad.s === 400 && bad.j.code === "LAYOUT_INVALID" && missing.s === 400 && missing.j.code === "LAYOUT_INVALID", `${bad.s} ${missing.s}`);
    const unknown = await call("POST", P(99999999), { layout: "per_position" }, undefined, { "x-admin-secret": ADMIN });
    check("2c. an unknown organization: 404", unknown.s === 404, String(unknown.s));
    const dry = await call("POST", P(orgX), { layout: "per_position" }, undefined, { "x-admin-secret": ADMIN });
    check("2d. a dry run says what changes and writes nothing", dry.s === 200 && dry.j.dryRun === true && dry.j.labs === 1 && dry.j.changes === true
      && dry.j.before.layout === "per_person" && dry.j.after.layout === "per_position" && stored(orgX) === null && auditCount() === a0, dry.text.slice(0, 300));
    const noCount = await call("POST", P(orgX), { layout: "per_position", dryRun: false }, undefined, { "x-admin-secret": ADMIN });
    const wrongCount = await call("POST", P(orgX), { layout: "per_position", dryRun: false, expectedLabs: 5 }, undefined, { "x-admin-secret": ADMIN });
    check("2e. an apply without the dry run's lab count: 409 COUNT_CHANGED, nothing stored", noCount.s === 409 && wrongCount.s === 409 && wrongCount.j.code === "COUNT_CHANGED" && stored(orgX) === null, `${noCount.s} ${wrongCount.s}`);
    const apply = await call("POST", P(orgX), { layout: "per_position", dryRun: false, expectedLabs: 1 }, undefined, { "x-admin-secret": ADMIN });
    check("2f. an apply stores it and reads it back", apply.s === 200 && apply.j.dryRun === false && apply.j.readBack.layout === "per_position" && stored(orgX) === "per_position", apply.text.slice(0, 300));
    const audit = sqlite.prepare("SELECT * FROM audit_log WHERE entity_type = 'cms209_layout' ORDER BY id DESC LIMIT 1").get() as any;
    check("2g. one audit row, as user 0, with before and after", auditCount() === a0 + 1 && audit && Number(audit.user_id) === 0 && String(audit.entity_id) === String(orgX)
      && JSON.parse(audit.before_json).layout === "per_person" && JSON.parse(audit.after_json).layout === "per_position", JSON.stringify(audit));
    const read = await call("GET", P(orgX), undefined, undefined, { "x-admin-secret": ADMIN });
    const readNoSecret = await call("GET", P(orgX), undefined);
    check("2h. the admin read gives the layout and the lab count; refused without the secret", read.s === 200 && read.j.layout === "per_position" && read.j.labs === 1 && readNoSecret.s === 403, read.text.slice(0, 200));
    const yPerson = await call("POST", P(orgY), { layout: "per_person", dryRun: false, expectedLabs: 1 }, undefined, { "x-admin-secret": ADMIN });
    check("2i. per_person is stored as NULL (the default), so organization Y reads as one that chose nothing", yPerson.s === 200 && yPerson.j.changes === false && stored(orgY) === null, yPerson.text.slice(0, 200));

    // 3. after
    check("3a. lab A (organization X) reads per_position; B (organization Y) and C (none) read per_person",
      cms209LayoutForLab(sqlite, A.labId) === "per_position" && cms209LayoutForLab(sqlite, B.labId) === "per_person" && cms209LayoutForLab(sqlite, C.labId) === "per_person");
    const after = { A: linesOf(A.labId, cms209LayoutForLab(sqlite, A.labId)), B: linesOf(B.labId, cms209LayoutForLab(sqlite, B.labId)), C: linesOf(C.labId, cms209LayoutForLab(sqlite, C.labId)) };
    check("3b. lab A prints #2095's lines: one per CLIA position, the name on the first line, M or H on each (19 lines)", JSON.stringify(after.A) === JSON.stringify(PER_POSITION), JSON.stringify(after.A));
    check("3c. lab B (another organization) prints main's per-person lines, line for line (10 lines)", JSON.stringify(after.B) === JSON.stringify(PER_PERSON) && JSON.stringify(after.B) === JSON.stringify(linesOf(B.labId)), JSON.stringify(after.B));
    check("3d. lab C (no organization) prints main's per-person lines, line for line (10 lines)", JSON.stringify(after.C) === JSON.stringify(PER_PERSON) && JSON.stringify(after.C) === JSON.stringify(linesOf(C.labId)), JSON.stringify(after.C));
    check("3e. B's and C's lines are the same as before the change", JSON.stringify(after.B) === JSON.stringify(linesBefore.B) && JSON.stringify(after.C) === JSON.stringify(linesBefore.C));

    // 4. both PDF routes
    const pagesFrom = async (url: string, token: string, headers: Record<string, string> = {}) => {
      const r = await call("POST", url, {}, token, headers);
      const pdf = r.j.token ? await fetch(`${base}/api/pdf/${r.j.token}`) : null;
      const bytes = pdf && pdf.ok ? Buffer.from(await pdf.arrayBuffer()) : null;
      return { s: r.s, pages: bytes && bytes.subarray(0, 5).toString() === "%PDF-" ? (await PDFDocument.load(bytes)).getPageCount() : 0 };
    };
    for (const [tag, lab, want] of [["A", A, 3], ["B", B, 2], ["C", C, 2]] as const) {
      const scoped = await pagesFrom(`/api/labs/${lab.labId}/staff/cms209`, lab.token);
      const legacy = await pagesFrom("/api/staff/cms209", lab.token, { "X-Active-Lab-Id": String(lab.labId) });
      check(`4${tag}. lab ${tag}: both PDF routes build ${want === 3 ? "two form sheets" : "one form sheet"} plus the specialty page`,
        scoped.s === 200 && legacy.s === 200 && scoped.pages === want && legacy.pages === want, `scoped ${scoped.s}/${scoped.pages} legacy ${legacy.s}/${legacy.pages}`);
    }

    // 5. back to the default
    const back = await call("POST", P(orgX), { layout: null, dryRun: false, expectedLabs: 1 }, undefined, { "x-admin-secret": ADMIN });
    check("5. layout null returns organization X to the default: lab A prints per-person lines again", back.s === 200 && stored(orgX) === null
      && cms209LayoutForLab(sqlite, A.labId) === "per_person" && JSON.stringify(linesOf(A.labId, cms209LayoutForLab(sqlite, A.labId))) === JSON.stringify(PER_PERSON), back.text.slice(0, 200));
  } finally {
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
