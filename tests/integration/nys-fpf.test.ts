// tests/integration/nys-fpf.test.ts
//
// NYS CLEP PR 4 (Michael 2026-12-18, Q78 = 1): New York's Facility Personnel Form (DOH 709) on VeritaStaff (server/nysFpf.ts,
// server/nysFpfWorkbook.ts, shared/nysFpf.ts). Checks:
//   1. A CLIA laboratory: all three routes answer 404 NOT_NYS_LAB and nothing is written.
//   2. A NYS-CLEP laboratory with nothing entered: the active roster only (not inactive or terminated people), what VeritaStaff
//      holds, the supervisory default from CLIA roles, the department default from assigned analyzers, the CQ number.
//   3. What an entry must be: NYS's codes (400 BAD_CODE naming the field), a 4-digit year, text limits, no patient information
//      (400 PHI_REFUSED), a person on this lab's roster. Nothing refused is stored.
//   4. Saving: one audit row per change (veritastaff, nys_fpf, create then update with before and after), a field left out kept,
//      an unchanged save writes nothing, a stored value wins over each default and clearing it brings the default back.
//   5. Who: an editor saves; a view-only seat and a Staff login can't; a Staff login reads only their own row and is refused the
//      download (403 STAFF_OWN_ONLY); another customer can't read.
//   6. The download: every zip part except xl/worksheets/sheet6.xml byte-identical to the bundled original, in the same order;
//      the 8 x14 validations still there; the header and every row's cells in the form's order with each cell's style kept; U to
//      W empty; nothing else in the sheet changed.
//   7. 23 people: rows 35 to 38 copied from row 34 (same styles), renumbered, the dimension A1:W38, the parts still identical.
//   8. Another lab of the same owner can't reach this lab's people; back to CLIA, 404 again and nothing deleted.
//
// Boots the REAL routes against a throwaway SQLite DB (made-up rows only). Run: npm run test:nys-fpf
import fs from "node:fs";
import JSZip from "jszip";
import { inspectionWorld } from "./inspectionFixture";
import { fpfExcelSerial } from "../../shared/nysFpf";

async function main() {
  const w = await inspectionWorld("nysfpf");
  const { A, B, call, check, sqlite, roster, one, all, audits, seed, staffEmp, staffLabId, now } = w;
  const { OWNER, OTHER, EDITOR, VIEWER, STAFF, ADMIN_A } = w;
  const regime = (lab: number, r: string) => sqlite.prepare("UPDATE labs SET primary_regime = ? WHERE id = ?").run(r, lab);
  const url = (lab: number, rest = "") => `/api/labs/${lab}/nys-fpf${rest}`;
  const xlsx = (lab: number) => `/api/labs/${lab}/nys-fpf.xlsx`;
  const fpfCount = () => Number(one("SELECT COUNT(*) AS n FROM staff_nys_fpf").n);
  sqlite.prepare("UPDATE labs SET clia_number = '33D9999901', lab_name = 'Made-up Lab A & Annex' WHERE id = ?").run(A);

  // The roster of lab A (Stef Staff, the Staff login's own row, is already on it).
  const person = (first: string, last: string, hire: string | null, roles: string[] = []) => {
    const id = roster(first, last);
    sqlite.prepare("UPDATE staff_employees SET hire_date = ?, title = ? WHERE id = ?").run(hire, `Made-up title ${last}`, id);
    for (const role of roles) seed("staff_roles", { employee_id: id, lab_id: staffLabId, role, all_specialties: 0 });
    return id;
  };
  const dir = person("Dana", "Director", "2010-06-01", ["LD"]);
  const asst = person("Avery", "Assistant", "2015-01-15", ["TS"]);
  const tech = person("Mia", "Tech", "2019-03-15", ["TP"]);
  const gen = person("Gil", "General", "2018-11-30", ["GS", "TP"]);
  const gone = person("Tom", "Terminated", "2012-01-01", ["TP"]);
  sqlite.prepare("UPDATE staff_employees SET terminated_at = ?, termination_reason = 'Made-up' WHERE id = ?").run(now, gone);
  const inactive = person("Ina", "Inactive", "2012-01-01", ["TP"]);
  sqlite.prepare("UPDATE staff_employees SET status = 'inactive' WHERE id = ?").run(inactive);
  // Analyzers on lab A's map, and one on another lab's map (never a department here).
  const mapA = seed("veritamap_maps", { user_id: OWNER.id, name: "Made-up map A", lab_id: A, created_at: now, updated_at: now });
  const mapB = seed("veritamap_maps", { user_id: OWNER.id, name: "Made-up map B", lab_id: B, created_at: now, updated_at: now });
  const inst = (map: number, name: string, category: string) => seed("veritamap_instruments", { map_id: map, instrument_name: name, category, created_at: now });
  const chem = inst(mapA, "Made-up Chem 1", "Chemistry"), heme = inst(mapA, "Made-up Heme 1", "Hematology"), chem2 = inst(mapA, "Made-up Chem 2", "Chemistry");
  const elsewhere = inst(mapB, "Made-up Micro B", "Microbiology");
  const assign = (emp: number, instrument: number) => seed("staff_employee_instruments", { employee_id: emp, instrument_id: instrument, created_at: now });
  assign(tech, heme); assign(tech, chem); assign(tech, chem2); assign(tech, elsewhere); assign(gen, heme);

  // ── 1. A CLIA laboratory ──────────────────────────────────────────────────────────────────────────────────────────────
  regime(A, "CLIA");
  const g1 = await call(OWNER, "GET", url(A));
  const p1 = await call(OWNER, "PUT", url(A, `/${tech}`), { degree: "Bach" });
  const x1 = await call(OWNER, "GET", xlsx(A));
  check("1a. CLIA lab: GET, PUT and the download all answer 404 NOT_NYS_LAB", [g1, p1, x1].every((r) => r.s === 404 && r.j?.code === "NOT_NYS_LAB"), [g1, p1, x1].map((r) => `${r.s} ${r.j?.code}`).join(", "));
  check("1b. CLIA lab: nothing written", fpfCount() === 0 && audits("nys_fpf").length === 0, String(fpfCount()));
  const xStaffClia = await call(STAFF, "GET", xlsx(A));
  check("1c. CLIA lab: a Staff login gets the same 404, not a staff refusal", xStaffClia.s === 404 && xStaffClia.j?.code === "NOT_NYS_LAB", `${xStaffClia.s} ${xStaffClia.j?.code}`);

  // ── 2. A NYS-CLEP laboratory with nothing entered ─────────────────────────────────────────────────────────────────────
  regime(A, "NYS-CLEP");
  const g2 = await call(OWNER, "GET", url(A));
  const today: string = g2.j?.today;
  const ids = (g2.j?.people ?? []).map((p: any) => p.staff_employee_id);
  const pOf = (r: any, id: number) => (r.j?.people ?? []).find((p: any) => p.staff_employee_id === id);
  check("2a. NYS lab: 200 with the active roster only (inactive and terminated people left out)", g2.s === 200 && g2.j.ownOnly === false && g2.j.formNumber === "DOH 709 REV 07102018"
    && [dir, asst, tech, gen, staffEmp].every((id) => ids.includes(id)) && !ids.includes(gone) && !ids.includes(inactive) && ids.length === 5, `${g2.s} ${JSON.stringify(ids)}`);
  const t2 = pOf(g2, tech), d2 = pOf(g2, dir), gn2 = pOf(g2, gen);
  check("2b. what VeritaStaff holds: name, title, hire date, CLIA roles", t2?.last_name === "Tech" && t2?.first_name === "Mia" && t2?.title === "Made-up title Tech"
    && t2?.hire_date === "2019-03-15" && JSON.stringify(t2?.clia_roles) === '["TP"]' && JSON.stringify(gn2?.clia_roles) === '["GS","TP"]', JSON.stringify(t2));
  check("2c. supervisory default: Y for LD, TS and GS; N for TP only", d2?.form.supervisory === "Y" && pOf(g2, asst)?.form.supervisory === "Y" && gn2?.form.supervisory === "Y"
    && t2?.form.supervisory === "N" && t2?.form.supervisory_source === "default", `${d2?.form.supervisory} ${t2?.form.supervisory}`);
  check("2d. department default: this lab's assigned analyzers' categories, once each, joined with / (another lab's analyzer left out)",
    t2?.default_department === "Chemistry/Hematology" && t2?.form.department === "Chemistry/Hematology" && t2?.form.department_source === "default"
    && gn2?.form.department === "Hematology" && d2?.form.department === "" && d2?.form.department_source === "none", `${t2?.form.department} | ${gn2?.form.department} | ${d2?.form.department}`);
  check("2e. nothing entered: no stored row, every coded field blank, no shift ticked", t2?.stored === null && t2?.form.degree === null && t2?.form.fpf_job_title === null
    && t2?.form.shift_wd_day === 0 && t2?.form.nys_license_number === "" && t2?.form.nys_license_type === "");
  // A certificate of qualification from the NYS certificates tab (PR 3): an unexpired one with a number, and an expired one.
  const cqPost = await call(OWNER, "POST", `/api/labs/${A}/nys-cq/certificates`, { staff_employee_id: dir, cq_type: "LD", certificate_number: "MADE-UP-CQ-77", expiration_date: "2099-12-31" });
  await call(OWNER, "POST", `/api/labs/${A}/nys-cq/certificates`, { staff_employee_id: asst, cq_type: "TD", certificate_number: "MADE-UP-OLD", expiration_date: "2001-01-01", categories: ["15"] });
  const g2b = await call(OWNER, "GET", url(A));
  const d2b = pOf(g2b, dir), a2b = pOf(g2b, asst);
  check("2f. the director's unexpired CQ number fills ID Number or CQ Code, and the type reads CQ", cqPost.s === 201 && d2b?.cq?.certificate_number === "MADE-UP-CQ-77"
    && d2b?.form.nys_license_number === "MADE-UP-CQ-77" && d2b?.form.license_number_source === "cq" && d2b?.form.nys_license_type === "CQ", JSON.stringify(d2b?.form));
  check("2g. an expired CQ is not used", a2b?.cq === null && a2b?.form.nys_license_number === "", JSON.stringify(a2b?.cq));
  check("2h. nothing entered yet: the order is everyone by last name (no job codes)", JSON.stringify(g2b.j.people.map((p: any) => p.last_name)) === JSON.stringify(["Assistant", "Director", "General", "Staff", "Tech"]),
    JSON.stringify(g2b.j.people.map((p: any) => p.last_name)));

  // ── 3. What an entry must be ──────────────────────────────────────────────────────────────────────────────────────────
  const put = (who: any, emp: number, body: any, lab = A) => call(who, "PUT", url(lab, `/${emp}`), body);
  const refused = async (name: string, body: any, code: string, field: string | null, status = 400, emp = tech) => {
    const r = await put(OWNER, emp, body);
    check(name, r.s === status && r.j?.code === code && (field === null || r.j?.field === field), `${r.s} ${JSON.stringify(r.j)}`);
  };
  await refused("3a. a degree not on NYS's list: 400 BAD_CODE naming degree", { degree: "BS" }, "BAD_CODE", "degree");
  await refused("3b. a job title not on the list: 400 BAD_CODE naming fpf_job_title", { fpf_job_title: "MLS" }, "BAD_CODE", "fpf_job_title");
  await refused("3c. a license type not on the list: 400 BAD_CODE naming nys_license_type", { nys_license_type: "MLS" }, "BAD_CODE", "nys_license_type");
  await refused("3d. hours not on the list: 400 BAD_CODE naming employment_hours", { employment_hours: "Full time" }, "BAD_CODE", "employment_hours");
  await refused("3e. supervisory not Y or N: 400 BAD_CODE naming supervisory", { supervisory: "Yes" }, "BAD_CODE", "supervisory");
  await refused("3f. years experience not on the list: 400 BAD_CODE naming years_experience", { years_experience: "10" }, "BAD_CODE", "years_experience");
  await refused("3g. a 2-digit year: 400 BAD_YEAR", { degree_year: "08" }, "BAD_YEAR", "degree_year");
  await refused("3h. a major over 60 characters: 400 TEXT_TOO_LONG", { major: "m".repeat(61) }, "TEXT_TOO_LONG", "major");
  await refused("3i. patient information in the major: 400 PHI_REFUSED", { major: "MRN 12345678" }, "PHI_REFUSED", "major");
  await refused("3j. patient information in the department: 400 PHI_REFUSED", { department: "DOB: 01/02/1960" }, "PHI_REFUSED", "department");
  await refused("3k. a person on another lab's roster: 404 EMPLOYEE_NOT_IN_LAB",
    { degree: "Bach" }, "EMPLOYEE_NOT_IN_LAB", null, 404, seed("staff_employees", { user_id: OWNER.id, lab_id: staffLabId, tier2_lab_id: B, first_name: "Bea", last_name: "Elsewhere", status: "active" }));
  await refused("3l. no such person: 404 EMPLOYEE_NOT_IN_LAB", { degree: "Bach" }, "EMPLOYEE_NOT_IN_LAB", null, 404, 999999);
  check("3m. nothing refused was stored or audited", fpfCount() === 0 && audits("nys_fpf").length === 0, String(fpfCount()));

  // ── 4. Saving ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const full = {
    degree: "Bach", major: "Medical Technology", degree_year: 2016, education_location: "D", years_experience: 5, fpf_job_title: "MT",
    shift_wd_evening: true, shift_we_night: true, employment_hours: "FT", nys_license_type: "CLT", nys_license_number: "MADE-UP-0001",
  };
  const s1 = await put(OWNER, tech, full);
  const row1 = one("SELECT * FROM staff_nys_fpf WHERE staff_employee_id = ?", tech);
  const a1 = audits("nys_fpf", tech);
  check("4a. the owner saves a row: stored, with who and when", s1.s === 200 && s1.j?.changed === true && row1?.lab_id === A && row1?.degree === "Bach"
    && row1?.degree_year === 2016 && row1?.years_experience === "5" && row1?.shift_wd_evening === 1 && row1?.shift_wd_day === 0 && row1?.updated_by_user_id === OWNER.id && !!row1?.updated_at, `${s1.s} ${JSON.stringify(row1)}`);
  check("4b. one audit row: veritastaff, nys_fpf, create, the person's id, the values after", a1.length === 1 && a1[0].module === "veritastaff" && a1[0].action === "create"
    && a1[0].entity_id === String(tech) && JSON.parse(a1[0].after_json).fpf_job_title === "MT" && a1[0].before_json == null && /Mia Tech/.test(a1[0].entity_label), JSON.stringify(a1));
  check("4c. the answer is the person as the tab shows them", s1.j?.person?.form?.nys_license_number === "MADE-UP-0001" && s1.j?.person?.form?.license_number_source === "entered"
    && s1.j?.person?.form?.department === "Chemistry/Hematology", JSON.stringify(s1.j?.person?.form));
  const s2 = await put(OWNER, tech, { supervisory: "Y", department: "Core Lab" });
  const row2 = one("SELECT * FROM staff_nys_fpf WHERE staff_employee_id = ?", tech);
  const a2 = audits("nys_fpf", tech);
  check("4d. a second save of two fields keeps every field left out", s2.s === 200 && row2.degree === "Bach" && row2.major === "Medical Technology" && row2.nys_license_number === "MADE-UP-0001"
    && row2.supervisory === "Y" && row2.department === "Core Lab", JSON.stringify(row2));
  check("4e. it wrote one update audit row with before and after", a2.length === 2 && a2[1].action === "update" && JSON.parse(a2[1].before_json).supervisory === null
    && JSON.parse(a2[1].after_json).supervisory === "Y" && JSON.parse(a2[1].after_json).department === "Core Lab");
  check("4f. a stored value wins over each default (supervisory Y over N, department over the analyzers)", s2.j?.person?.form?.supervisory === "Y" && s2.j?.person?.form?.supervisory_source === "entered"
    && s2.j?.person?.form?.department === "Core Lab" && s2.j?.person?.form?.department_source === "entered");
  const s3 = await put(OWNER, tech, { supervisory: "Y" });
  check("4g. an unchanged save writes nothing and no audit row", s3.s === 200 && s3.j?.changed === false && audits("nys_fpf", tech).length === 2, `${s3.s} ${s3.j?.changed}`);
  const s4 = await put(OWNER, tech, { supervisory: null, department: "" });
  check("4h. clearing supervisory and department brings the defaults back", s4.s === 200 && s4.j?.person?.form?.supervisory === "N" && s4.j?.person?.form?.supervisory_source === "default"
    && s4.j?.person?.form?.department === "Chemistry/Hematology" && audits("nys_fpf", tech).length === 3, JSON.stringify(s4.j?.person?.form));
  // The rest of the lab, so the order and the form have every case.
  await put(OWNER, dir, { fpf_job_title: "DI/S", degree: "MD", degree_year: "2004", education_location: "D", years_experience: ">6", shift_wd_day: 1, employment_hours: "FT" });
  await put(ADMIN_A, asst, { fpf_job_title: "AD", degree: "PhD", years_experience: "<1", employment_hours: "PT", nys_license_type: "CQ", nys_license_number: "MADE-UP-CQ-12" });
  const byEditor = await put(EDITOR, gen, { fpf_job_title: "S", degree: "Assoc", years_experience: 1, employment_hours: "PD", shift_we_day: true, shift_we_evening: true });
  check("4i. an admin and an editor with VeritaStaff edit save (200)", byEditor.s === 200 && one("SELECT fpf_job_title FROM staff_nys_fpf WHERE staff_employee_id = ?", asst)?.fpf_job_title === "AD", `${byEditor.s} ${JSON.stringify(byEditor.j)}`);
  const g4 = await call(OWNER, "GET", url(A));
  check("4j. the form's order: DI/S, then AD, then other codes by last name (General, Tech), then no code (Staff)",
    JSON.stringify(g4.j.people.map((p: any) => p.last_name)) === JSON.stringify(["Director", "Assistant", "General", "Tech", "Staff"]), JSON.stringify(g4.j.people.map((p: any) => p.last_name)));

  // ── 5. Who ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const byViewer = await put(VIEWER, tech, { degree: "MS" });
  const byStaff = await put(STAFF, staffEmp, { degree: "MS" });
  check("5a. a view-only seat and a Staff login can't save (403), and nothing changed", byViewer.s === 403 && byStaff.s === 403 && one("SELECT degree FROM staff_nys_fpf WHERE staff_employee_id = ?", tech).degree === "Bach"
    && !one("SELECT id FROM staff_nys_fpf WHERE staff_employee_id = ?", staffEmp), `${byViewer.s} ${byStaff.s}`);
  const viewerRead = await call(VIEWER, "GET", url(A));
  const viewerX = await call(VIEWER, "GET", xlsx(A));
  check("5b. a view-only seat reads every row and downloads the form", viewerRead.s === 200 && viewerRead.j.people.length === 5 && viewerX.s === 200, `${viewerRead.s} ${viewerX.s}`);
  const staffRead = await call(STAFF, "GET", url(A));
  check("5c. a Staff login reads only their own row", staffRead.s === 200 && staffRead.j.ownOnly === true && staffRead.j.people.length === 1
    && staffRead.j.people[0].staff_employee_id === staffEmp && !JSON.stringify(staffRead.j).includes("Mia"), `${staffRead.s} ${JSON.stringify(staffRead.j).slice(0, 300)}`);
  const staffX = await call(STAFF, "GET", xlsx(A));
  check("5d. a Staff login is refused the download: 403 STAFF_OWN_ONLY", staffX.s === 403 && staffX.j?.code === "STAFF_OWN_ONLY", `${staffX.s} ${JSON.stringify(staffX.j)}`);
  const other = await call(OTHER, "GET", url(A));
  const otherX = await call(OTHER, "GET", xlsx(A));
  const otherPut = await put(OTHER, tech, { degree: "MS" });
  check("5e. another customer can't read, download or save (403 or 404)", [other, otherX, otherPut].every((r) => [403, 404].includes(r.s)), [other, otherX, otherPut].map((r) => r.s).join(" "));

  // ── 6. The download ───────────────────────────────────────────────────────────────────────────────────────────────────
  const SHEET = "xl/worksheets/sheet6.xml";
  const original = await JSZip.loadAsync(fs.readFileSync("server/data/NYSFPF02102023.xlsx"));
  const origSheet = await original.file(SHEET)!.async("string");
  const origNames = Object.keys(original.files);
  const download = async () => {
    const r = await call(OWNER, "GET", xlsx(A));
    const zip = await JSZip.loadAsync(r.buf);
    return { r, zip, sheet: await zip.file(SHEET)!.async("string") };
  };
  const partsSame = async (zip: JSZip) => {
    const names = Object.keys(zip.files);
    if (JSON.stringify(names) !== JSON.stringify(origNames)) return `names ${names.length} vs ${origNames.length}`;
    for (const n of names) {
      if (n === SHEET) continue;
      const a = await zip.file(n)!.async("uint8array"), b = await original.file(n)!.async("uint8array");
      if (Buffer.compare(Buffer.from(a), Buffer.from(b)) !== 0) return n;
    }
    return "same";
  };
  const cellsOf = (xml: string) => {
    const m = new Map<string, { s: string | null; t: string | null; v: string | null; raw: string }>();
    for (const c of xml.matchAll(/<c r="([A-Z]+\d+)"(?: s="(\d+)")?(?: t="(\w+)")?\s*(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const inner = c[4] ?? "";
      const v = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? null;
      m.set(c[1], { s: c[2] ?? null, t: c[3] ?? null, v, raw: c[0] });
    }
    return m;
  };
  const x6 = await download();
  const head = (await fetch(`${w.base}${xlsx(A)}`, { headers: { Authorization: `Bearer ${OWNER.token}` } })).headers;
  check("6a. 200, a zip served as an xlsx", x6.r.s === 200 && x6.r.buf.subarray(0, 2).toString() === "PK"
    && head.get("content-type") === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", `${x6.r.s} ${head.get("content-type")}`);
  const cd = head.get("content-disposition") || "";
  check("6b. named NYS_Facility_Personnel_Form_<lab name>_<date>.xlsx", cd === `attachment; filename="NYS_Facility_Personnel_Form_Made-up_Lab_A_Annex_${today}.xlsx"`, cd);
  check("6c. every zip part but the FPF sheet is byte-identical to NYS's original, in the same order", (await partsSame(x6.zip)) === "same", await partsSame(x6.zip));
  const extOut = x6.sheet.slice(x6.sheet.indexOf("<extLst>")), extOrig = origSheet.slice(origSheet.indexOf("<extLst>"));
  check("6d. the 8 x14 data validations are still there, unchanged", (x6.sheet.match(/<x14:dataValidation /g) || []).length === 8 && extOut === extOrig);
  const c6 = cellsOf(x6.sheet), o6 = cellsOf(origSheet);
  const text = (ref: string) => (c6.get(ref)?.t === "inlineStr" ? c6.get(ref)?.v : null);
  const num = (ref: string) => (c6.get(ref)?.t === null && c6.get(ref)?.v != null ? Number(c6.get(ref)!.v) : null);
  check("6e. header: A3 the lab's name (escaped), A4 CLIA and its number, from the live labs row", text("A3") === "Made-up Lab A &amp; Annex" && text("A4") === "CLIA 33D9999901"
    && x6.sheet.includes('<c r="A3" s="123" t="inlineStr">'), `${text("A3")} | ${text("A4")}`);
  check("6f. PFI, consultant and survey date left blank", ["B7", "T7", "K10"].every((r) => !c6.get(r) || /\/>$/.test(c6.get(r)!.raw)));
  check("6g. rows in the form's order: Director, Assistant, General, Tech, Staff", JSON.stringify([16, 17, 18, 19, 20].map((r) => text(`A${r}`))) === JSON.stringify(["Director", "Assistant", "General", "Tech", "Staff"])
    && text("B16") === "Dana" && text("B20") === "Stef" && !c6.get("A21")?.v, JSON.stringify([16, 17, 18, 19, 20, 21].map((r) => text(`A${r}`))));
  // Mia Tech, row 19: every column.
  check("6h. Mia Tech's row: degree, major, year as a number, F/D, years 5 as a number, job title, department default, supervisory N",
    text("C19") === "Bach" && text("D19") === "Medical Technology" && num("E19") === 2016 && text("F19") === "D" && num("G19") === 5 && text("H19") === "MT"
    && text("I19") === "Chemistry/Hematology" && text("J19") === "N", ["C19", "D19", "E19", "F19", "G19", "H19", "I19", "J19"].map((r) => c6.get(r)?.raw).join(" "));
  check("6i. shifts as X: weekday evening and weekend night only; hours FT", !c6.get("K19")?.v && text("L19") === "X" && !c6.get("M19")?.v && !c6.get("N19")?.v && !c6.get("O19")?.v
    && text("P19") === "X" && text("Q19") === "FT");
  check("6j. date of hire 2019-03-15 as the date serial 43539, in a cell whose style is a date format", num("R19") === 43539 && fpfExcelSerial("2019-03-15") === 43539 && c6.get("R19")?.s === "15");
  check("6k. license number and type as entered", text("S19") === "MADE-UP-0001" && text("T19") === "CLT");
  check("6l. the director: MD, year 2004, >6 as text, DI/S, supervisory Y (LD), the CQ number with type CQ, hired 2010-06-01",
    text("C16") === "MD" && num("E16") === 2004 && text("G16") === "&gt;6" && text("H16") === "DI/S" && text("J16") === "Y" && text("K16") === "X"
    && text("S16") === "MADE-UP-CQ-77" && text("T16") === "CQ" && num("R16") === fpfExcelSerial("2010-06-01") && c6.get("R16")?.s === "14", ["G16", "S16", "T16", "R16"].map((r) => c6.get(r)?.raw).join(" "));
  check("6m. the assistant: <1 as text, PT, CQ number as entered; the general supervisor: 1 as a number, PD, weekend day and evening",
    text("G17") === "&lt;1" && text("Q17") === "PT" && text("S17") === "MADE-UP-CQ-12" && num("G18") === 1 && text("Q18") === "PD" && text("N18") === "X" && text("O18") === "X");
  check("6n. Stef Staff (nothing entered): names, supervisory N, hire date only if VeritaStaff has one, nothing else",
    text("A20") === "Staff" && text("J20") === "N" && ["C20", "D20", "E20", "F20", "G20", "H20", "K20", "Q20", "S20", "T20"].every((r) => !c6.get(r)?.v));
  const uvwEmpty = (cells: Map<string, any>) => Array.from(cells.entries()).filter(([ref]) => /^[UVW]\d+$/.test(ref) && Number(ref.slice(1)) >= 16).every(([, c]) => /\/>$/.test(c.raw));
  check("6o. U to W (CLEP Review) stay empty on every row", uvwEmpty(c6));
  check("6p. every filled cell keeps the style NYS gave it", Array.from(c6.entries()).every(([ref, c]) => !o6.get(ref) || o6.get(ref)!.s === c.s));
  // Put every filled cell back to the empty cell it was: the sheet must then be NYS's own, byte for byte.
  const emptied = (xml: string, lastRow: number) => {
    let out = xml.replace(/<c r="([A-Z]+\d+)"( s="\d+")? t="inlineStr"><is><t xml:space="preserve">[\s\S]*?<\/t><\/is><\/c>/g, '<c r="$1"$2/>')
      .replace(/<c r="([A-Z]+\d+)"( s="\d+")?><v>[^<]*<\/v><\/c>/g, (m, ref, s) => (o6.get(ref)?.v != null ? m : `<c r="${ref}"${s ?? ""}/>`));
    out = out.replace(/<row r="(3[5-9]|[4-9]\d|\d{3,})"[\s\S]*?<\/row>/g, "");
    return out.replace(`<dimension ref="A1:W${lastRow}"/>`, '<dimension ref="A1:W34"/>');
  };
  check("6q. nothing else in the sheet changed: with the entries taken out it is NYS's sheet exactly", emptied(x6.sheet, 34) === origSheet);

  // ── 7. More people than NYS's 19 styled rows ──────────────────────────────────────────────────────────────────────────
  for (let i = 1; i <= 18; i++) person(`Made${i}`, `Zz Person ${String(i).padStart(2, "0")}`, null);
  const x7 = await download();
  const c7 = cellsOf(x7.sheet), o34 = Array.from(o6.entries()).filter(([ref]) => /^[A-W]34$/.test(ref));
  check("7a. 23 people: rows 16 to 38, the last ones after the people with codes", text16(c7, 38) === "Zz Person 18" && text16(c7, 21) === "Zz Person 01" && text16(c7, 20) === "Staff", `${text16(c7, 20)} ${text16(c7, 21)} ${text16(c7, 38)}`);
  check("7b. rows 35 to 38 are copies of row 34: every cell A to W with row 34's style", [35, 36, 37, 38].every((r) => o34.every(([ref, c]) => c7.get(ref.replace(/34$/, String(r)))?.s === c.s)),
    [35, 38].map((r) => (/<row r="(\d+)"[^>]*>/.exec(x7.sheet.slice(x7.sheet.indexOf(`<row r="${r}"`)))?.[0] ?? "missing")).join(" "));
  const rowNums = Array.from(x7.sheet.matchAll(/<row r="(\d+)"/g)).map((m) => Number(m[1]));
  check("7c. rows numbered in order with no repeats, ending at 38; no row 39", rowNums.every((n, i) => i === 0 || n === rowNums[i - 1] + 1) && rowNums[rowNums.length - 1] === 38 && !c7.has("A39"));
  check("7d. the dimension is A1:W38", x7.sheet.includes('<dimension ref="A1:W38"/>') && !x7.sheet.includes('<dimension ref="A1:W34"/>'));
  check("7e. the parts are still NYS's, the validations still 8, U to W still empty", (await partsSame(x7.zip)) === "same" && (x7.sheet.match(/<x14:dataValidation /g) || []).length === 8 && uvwEmpty(c7));
  check("7f. with the entries and the added rows taken out, it is NYS's sheet exactly", emptied(x7.sheet, 38) === origSheet);
  check("7g. no hire date on file: R left empty", !c7.get("R38")?.v);

  // ── 8. Another lab of the same owner; back to CLIA ────────────────────────────────────────────────────────────────────
  const fromB = await put(OWNER, tech, { degree: "MS" }, B);
  check("8a. lab B (CLIA) can't reach lab A's person: 404 NOT_NYS_LAB", fromB.s === 404 && fromB.j?.code === "NOT_NYS_LAB", `${fromB.s} ${JSON.stringify(fromB.j)}`);
  regime(B, "NYS-CLEP");
  const fromB2 = await put(OWNER, tech, { degree: "MS" }, B);
  const listB = await call(OWNER, "GET", url(B));
  check("8b. lab B (NYS) can't change or list lab A's person (404 EMPLOYEE_NOT_IN_LAB; B's list has only B's people)", fromB2.s === 404 && fromB2.j?.code === "EMPLOYEE_NOT_IN_LAB"
    && listB.s === 200 && !listB.j.people.some((p: any) => p.staff_employee_id === tech) && one("SELECT degree FROM staff_nys_fpf WHERE staff_employee_id = ?", tech).degree === "Bach", `${fromB2.s} ${listB.s}`);
  regime(B, "CLIA");
  const before9 = fpfCount();
  regime(A, "CLIA");
  const g9 = await call(OWNER, "GET", url(A)), x9 = await call(OWNER, "GET", xlsx(A));
  check("8c. lab A back to CLIA: 404 again, and every stored row is still on file", g9.s === 404 && x9.s === 404 && fpfCount() === before9 && before9 === 4, `${g9.s} ${x9.s} ${before9}`);

  w.finish();
}

function text16(cells: Map<string, { t: string | null; v: string | null }>, row: number) {
  const c = cells.get(`A${row}`);
  return c?.t === "inlineStr" ? c.v : null;
}

main().catch((e) => { console.error(e); process.exit(1); });
