// scripts/verify-cms209-personnel.mjs
//
// Receipt for the CMS-209 personnel + medical-director fix (2026-10-03):
//   1. Testing Personnel (TP) prints ONLY when the TP position is explicitly
//      assigned. performs_testing is a roster attribute, never a CLIA position,
//      so it no longer auto-marks people as TP or puts position-less staff on
//      the form.
//   2. The designated medical director ALWAYS carries the LD designation: matched
//      onto a roster employee by name, or synthesized as an LD-only row if they
//      are not on the VeritaStaff roster.
//
// Run: npx tsx scripts/verify-cms209-personnel.mjs
import { cms209Model } from "../server/pdfReport.ts";

let pass = 0, fail = 0;
const ok = (n, c, d = "") => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n}${d ? " -- " + d : ""}`); } };
const emp = (last, first, pt, roles) => ({ last_name: last, first_name: first, middle_initial: null, highest_complexity: "H", performs_testing: pt, qualifications_text: null, roles });

// Case A — Michael's lab 3 shape: MD "David McCormick" not on roster; three
// performs_testing techs with NO assigned role; one real TP holder.
const A = cms209Model({
  medicalDirectorName: "David McCormick",
  employees: [
    emp("Chen", "Robert", 1, []),
    emp("Martinez", "Jennifer", 1, []),
    emp("Williams", "Sarah", 1, []),
    emp("Nguyen", "David", 0, []),
    emp("Veri", "Michael", 1, [{ role: "TP", specialty_number: null }, { role: "GS", specialty_number: null }]),
  ],
});
const rowsA = A.blocks.flat();
ok("A: director name = David McCormick", A.directorName === "David McCormick", A.directorName);
ok("A: first row is the MD, LD checked", A.blocks[0]?.[0]?.name === "David McCormick" && A.blocks[0][0].ld === true);
ok("A: un-designated testers excluded (Chen/Martinez/Williams/Nguyen)", !rowsA.some(r => /Chen|Martinez|Williams|Nguyen/.test(r.name)));
// The TP box rides the holder's first line, so it belongs to the block that starts with the holder's name.
const veriA = A.blocks.find(b => b[0]?.name === "Veri, Michael") || [];
ok("A: exactly one TP, and it is the explicit holder", rowsA.filter(r => r.tp).length === 1 && veriA.some(r => r.tp));

// Case B — MD matches a roster employee by name: that employee gets LD, no synthetic row.
const B = cms209Model({
  medicalDirectorName: "Michael Veri",
  employees: [emp("Veri", "Michael", 1, [{ role: "GS", specialty_number: null }])],
});
ok("B: director resolves to matched roster employee", B.directorName === "Veri, Michael", B.directorName);
ok("B: matched employee carries LD", B.blocks.flat().some(r => r.name === "Veri, Michael" && r.ld));
ok("B: exactly one LD (no duplicate synthetic row)", B.blocks.flat().filter(r => r.ld).length === 1);

// Case C — an explicit roster LD wins; MD designation does not duplicate.
const C = cms209Model({
  medicalDirectorName: "David McCormick",
  employees: [emp("Smith", "Jane", 0, [{ role: "LD", specialty_number: null }]), emp("Veri", "Michael", 1, [{ role: "TP", specialty_number: null }])],
});
ok("C: director from roster LD (Smith, Jane)", C.directorName === "Smith, Jane", C.directorName);
ok("C: no synthetic McCormick row", !C.blocks.flat().some(r => r.name === "David McCormick"));
ok("C: exactly one LD", C.blocks.flat().filter(r => r.ld).length === 1);

// Case D — explicit TP with performs_testing=0 is still included (fixes latent drop).
const D = cms209Model({
  medicalDirectorName: "",
  employees: [emp("Doe", "Ann", 0, [{ role: "TP", specialty_number: null }])],
});
ok("D: explicit TP with performs_testing=0 is included as TP", D.blocks.flat().some(r => r.name === "Doe, Ann" && r.tp));

// Case E — no MD designation, no roster LD: director blank, no synthetic row.
const E = cms209Model({ employees: [emp("Roe", "Ray", 1, [{ role: "TP", specialty_number: null }])] });
ok("E: no MD designation -> director blank, no synthetic LD row", E.directorName === "" && !E.blocks.flat().some(r => r.ld));

// ── One line per person (Michael 2026-12-24: "I have inspected hundreds of these and have never received them in this
// format", after the 12/23 one-line-per-position layout). Lines are added only for each TC/TS specialty, ascending, as the
// form's own example shows (John Smith: TC 8 on one line, TS 1 on the next); a TC and a TS on the same specialty share a
// line. The name and the LD, CC, GS, TP, CT/GS and CT boxes ride the first line; M or H prints on every line.
// The rosters below are made-up people.
const { buildEmployeeRows } = await import("../server/pdfReport.ts");
const { cms209Listed, withOneDirector, cms209RosterGaps } = await import("../server/cms209Roles.ts");
const R = (role, s = null) => ({ role, specialty_number: s });
const person = (last, first, mh, roles, extra = {}) => ({ last_name: last, first_name: first, middle_initial: null, highest_complexity: mh, performs_testing: 1, qualifications_text: null, roles, ...extra });
// Each line as a short code: the positions it holds ("LD+CC", "TC8+TS8", "-" for none), then M or H, then the name.
const code = (r) => {
  const pos = [r.ld && "LD", r.cc && "CC", r.tc && `TC${r.tc}`, r.ts && `TS${r.ts}`, r.gs && "GS", r.tp && "TP", r.ctGs && "CT/GS", r.ct && "CT"].filter(Boolean);
  return `${pos.join("+") || "-"}|${r.mh}|${r.name}`;
};
const lines = (p) => buildEmployeeRows(p).map(code);
const same = (n, got, want) => ok(n, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}`);

// F: a director who is also CC, TS in four pathology specialties, GS and cytology GS (roles stored out of order on purpose).
same("F1: a director who is also CC, TS in four specialties, GS and CT/GS: four lines, one per TS specialty, the other boxes on the first, H on each",
  lines(person("Ardent", "Paul", "H", [R("CT_GS"), R("TS", 16), R("GS"), R("TS", 13), R("CC"), R("TS", 15), R("LD"), R("TS", 14)])),
  ["LD+CC+TS13+GS+CT/GS|H|Ardent, Paul", "TS14|H|", "TS15|H|", "TS16|H|"]);
same("F2: a cytotechnologist is one CT line", lines(person("Birch", "Nora", "H", [R("CT")])), ["CT|H|Birch, Nora"]);
same("F3: TC 7, TC 8, TS 8, GS and TP are two lines: TC 7 with GS and TP on the first, TC 8 and TS 8 sharing the second, H on both",
  lines(person("Crane", "Lena", "H", [R("TP"), R("TS", 8), R("GS"), R("TC", 8), R("TC", 7)])),
  ["TC7+GS+TP|H|Crane, Lena", "TC8+TS8|H|"]);
// G: more shapes.
same("G1: TC 9 and TS 9 with GS and TP is one line", lines(person("Dale", "Iris", "H", [R("TC", 9), R("TS", 9), R("GS"), R("TP")])),
  ["TC9+TS9+GS+TP|H|Dale, Iris"]);
same("G1b: the form's own example: TC 8 and TS 1 are two lines, TS 1 first (ascending)", lines(person("Smith", "John", "H", [R("TC", 8), R("TS", 1)])),
  ["TS1|H|Smith, John", "TC8|H|"]);
same("G2: testing personnel only is one line", lines(person("Ennis", "Kay", "H", [R("TP")])), ["TP|H|Ennis, Kay"]);
same("G3: a moderate-only TC in two specialties prints M on both lines", lines(person("Frost", "Vida", "M", [R("TC", 4), R("TC", 3)])),
  ["TC3|M|Frost, Vida", "TC4|M|"]);
same("G4: a nurse doing moderate testing is one TP line, M", lines(person("Gale", "Hope", "M", [R("TP")])), ["TP|M|Gale, Hope"]);
// H: edge shapes.
same("H1: a duplicated stored role prints once", lines(person("Hale", "Ian", "H", [R("TS", 7), R("TS", 7), R("TP"), R("TP")])), ["TS7+TP|H|Hale, Ian"]);
same("H2: a TC with no specialty yet keeps one blank line with the name (the banner names the gap)", lines(person("Ives", "Jo", "H", [R("TC")])), ["-|H|Ives, Jo"]);
same("H3: no CLIA position, no line", lines(person("Jory", "Max", "H", [])), []);
same("H4: CT/GS and CT on one line", lines(person("Kemp", "Ada", "H", [R("CT"), R("CT_GS")])), ["CT/GS+CT|H|Kemp, Ada"]);
same("H5: LD, CC, GS and TP with no specialty are one line", lines(person("Lark", "Uma", "H", [R("LD"), R("CC"), R("GS"), R("TP")])), ["LD+CC+GS+TP|H|Lark, Uma"]);

// I: the whole model. The director's block comes first; one person's lines stay together; the synthetic director row
// (designated but not on the roster) keeps M or H blank.
const I = cms209Model({ medicalDirectorName: "", employees: [person("Zeal", "Ty", "M", [R("TP")]), person("Ardent", "Paul", "H", [R("LD"), R("CC"), R("TS", 13)])] });
same("I1: director first, one line per person", I.blocks.map(b => b.map(code)), [["LD+CC+TS13|H|Ardent, Paul"], ["TP|M|Zeal, Ty"]]);
const I2 = cms209Model({ medicalDirectorName: "Quinn Oduya", employees: [person("Zeal", "Ty", "M", [R("TP")])] });
same("I2: a designated director not on the roster is one LD line with M or H blank", I2.blocks[0].map(code), ["LD||Quinn Oduya"]);

// J: only one laboratory director. Two people hold LD; the designated medical director keeps it, the other loses only LD.
const twoLd = [person("Lowe", "Amy", "H", [R("LD"), R("TS", 7)]), person("Moss", "Ben", "H", [R("LD"), R("TP")])];
const J = cms209Model({ medicalDirectorName: "Ben Moss", employees: twoLd });
same("J1: the designated director keeps LD and leads; the other loses only the LD box, the rest stays",
  J.blocks.map(b => b.map(code)), [["LD+TP|H|Moss, Ben"], ["TS7|H|Lowe, Amy"]]);
ok("J2: director name is the designated one", J.directorName === "Moss, Ben", J.directorName);
const J3 = cms209Model({ medicalDirectorName: "", employees: [{ ...twoLd[0], status: "terminated" }, twoLd[1]] });
ok("J3: no designation: the active holder keeps LD over one who left", J3.directorName === "Moss, Ben" && J3.blocks.flat().filter(r => r.ld).length === 1, J3.directorName);
const jGaps = cms209RosterGaps(withOneDirector(twoLd, "Ben Moss").extraDirectors, []);
ok("J4: the readiness gaps name the other holder as a director item", jGaps.length === 1 && jGaps[0].name === "Lowe, Amy" && jGaps[0].kind === "director" && jGaps[0].role === "LD", JSON.stringify(jGaps));
ok("J5: one LD holder: nothing changes", withOneDirector([twoLd[0]], "Ben Moss").extraDirectors.length === 0);
ok("J6: the stored roles are not changed", twoLd[0].roles.some(r => r.role === "LD") && twoLd[1].roles.some(r => r.role === "LD"));

// K: everyone with responsibilities for testing in the last two years (FORM CMS-209 item 4). Lab today 2026-12-23.
const toLabDay = (instant) => new Date(new Date(instant).getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10); // Eastern, standard time
const addMonths = (day, m) => { const [y, mo, d] = day.split("-").map(Number); const t = new Date(Date.UTC(y, mo - 1 + m, 1)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); t.setUTCDate(Math.min(d, last)); return t.toISOString().slice(0, 10); };
const roster = [
  person("Active", "Al", "H", [R("TP")], { id: 1, status: "active" }),
  person("Recent", "Rae", "H", [R("TP")], { id: 2, status: "terminated", terminated_at: "2026-03-01" }),
  person("Edge", "Eve", "H", [R("TP")], { id: 3, status: "terminated", terminated_at: "2024-12-23" }),
  person("Old", "Ola", "H", [R("TP")], { id: 4, status: "terminated", terminated_at: "2024-12-22" }),
  person("Nodate", "Ned", "H", [R("GS"), R("TP")], { id: 5, status: "terminated", terminated_at: null }),
  person("Moment", "Mo", "H", [R("TP")], { id: 6, status: "terminated", terminated_at: "2024-12-23T03:30:00Z" }),
  person("Other", "Oz", "H", [R("TP")], { id: 7, status: "inactive" }),
  person("Clerk", "Cy", "H", [], { id: 8, status: "terminated", terminated_at: null }),
];
const K = cms209Listed(roster, "2026-12-23", toLabDay, addMonths);
same("K1: listed: active, left in the last two years, and left exactly two years ago today", K.listed.map(e => e.id), [1, 2, 3]);
ok("K2: left the day before the two years began is not listed", !K.listed.some(e => e.id === 4));
ok("K3: a moment is read as the lab's day: 2024-12-23 03:30 UTC is 2024-12-22 in Eastern, so not listed", !K.listed.some(e => e.id === 6));
same("K4: left with no date on file: not listed, returned for the gaps (only someone holding a position)", K.leftNoDate.map(e => e.id), [5]);
const kGaps = cms209RosterGaps([], K.leftNoDate);
ok("K5: the gap names them, their positions, and what to add", kGaps.length === 1 && kGaps[0].kind === "left_no_date" && kGaps[0].role === "GS, TP" && /add the date they left/.test(kGaps[0].reason), JSON.stringify(kGaps));
ok("K6: a status other than active or terminated stays off, as before", !K.listed.some(e => e.id === 7));

// P: the per_position layout (an organization set to it, server/cms209Layout.ts; Lifepoint Health, Michael 2026-12-24:
// "match their 209 to the email layout"). #2095's cases from d463d8b1, unchanged: one line per CLIA position in the form's
// column order (LD, CC, TC ascending, TS ascending, GS, TP, CT/GS, CT), the name on the first line only, M or H on every line.
// The per_person cases above call buildEmployeeRows with no layout, which is the default every other lab prints.
const pos = (p) => buildEmployeeRows(p, "per_position").map(code);
same("P-F1: director's eight positions, eight lines, column order, name once, H on each",
  pos(person("Ardent", "Paul", "H", [R("CT_GS"), R("TS", 16), R("GS"), R("TS", 13), R("CC"), R("TS", 15), R("LD"), R("TS", 14)])),
  ["LD|H|Ardent, Paul", "CC|H|", "TS13|H|", "TS14|H|", "TS15|H|", "TS16|H|", "GS|H|", "CT/GS|H|"]);
same("P-F2: a cytotechnologist is one CT line", pos(person("Birch", "Nora", "H", [R("CT")])), ["CT|H|Birch, Nora"]);
same("P-F3: TC 7, TC 8 and TS 8 are three lines (TC and TS on the same specialty are two), then GS, then TP",
  pos(person("Crane", "Lena", "H", [R("TP"), R("TS", 8), R("GS"), R("TC", 8), R("TC", 7)])),
  ["TC7|H|Crane, Lena", "TC8|H|", "TS8|H|", "GS|H|", "TP|H|"]);
same("P-G1: TC 9 and TS 9, GS and TP are four lines", pos(person("Dale", "Iris", "H", [R("TC", 9), R("TS", 9), R("GS"), R("TP")])),
  ["TC9|H|Dale, Iris", "TS9|H|", "GS|H|", "TP|H|"]);
same("P-G1b: the form's own example: TC 8 then TS 1 (column order)", pos(person("Smith", "John", "H", [R("TC", 8), R("TS", 1)])),
  ["TC8|H|Smith, John", "TS1|H|"]);
same("P-G2: testing personnel only is one line", pos(person("Ennis", "Kay", "H", [R("TP")])), ["TP|H|Ennis, Kay"]);
same("P-G3: a moderate-only TC in two specialties prints M on both lines", pos(person("Frost", "Vida", "M", [R("TC", 4), R("TC", 3)])),
  ["TC3|M|Frost, Vida", "TC4|M|"]);
same("P-G4: a nurse doing moderate testing is one TP line, M", pos(person("Gale", "Hope", "M", [R("TP")])), ["TP|M|Gale, Hope"]);
same("P-H1: a duplicated stored role prints once", pos(person("Hale", "Ian", "H", [R("TS", 7), R("TS", 7), R("TP"), R("TP")])), ["TS7|H|Hale, Ian", "TP|H|"]);
same("P-H2: a TC with no specialty yet keeps one blank line with the name", pos(person("Ives", "Jo", "H", [R("TC")])), ["-|H|Ives, Jo"]);
same("P-H3: no CLIA position, no line", pos(person("Jory", "Max", "H", [])), []);
same("P-H4: CT/GS before CT", pos(person("Kemp", "Ada", "H", [R("CT"), R("CT_GS")])), ["CT/GS|H|Kemp, Ada", "CT|H|"]);
same("P-H5: LD, CC, GS and TP are four lines", pos(person("Lark", "Uma", "H", [R("LD"), R("CC"), R("GS"), R("TP")])), ["LD|H|Lark, Uma", "CC|H|", "GS|H|", "TP|H|"]);
const PI = cms209Model({ layout: "per_position", medicalDirectorName: "", employees: [person("Zeal", "Ty", "M", [R("TP")]), person("Ardent", "Paul", "H", [R("LD"), R("CC"), R("TS", 13)])] });
same("P-I1: the whole model: director first, every position on its own line", PI.blocks.map(b => b.map(code)), [["LD|H|Ardent, Paul", "CC|H|", "TS13|H|"], ["TP|M|Zeal, Ty"]]);
const PI2 = cms209Model({ layout: "per_position", medicalDirectorName: "Quinn Oduya", employees: [person("Zeal", "Ty", "M", [R("TP")])] });
same("P-I2: a designated director not on the roster is one LD line with M or H blank", PI2.blocks[0].map(code), ["LD||Quinn Oduya"]);
const PJ = cms209Model({ layout: "per_position", medicalDirectorName: "Ben Moss", employees: twoLd });
same("P-J1: one director: the designated director keeps LD and leads; the other's LD line is gone, the rest stays",
  PJ.blocks.map(b => b.map(code)), [["LD|H|Moss, Ben", "TP|H|"], ["TS7|H|Lowe, Amy"]]);
// Q: the layout argument. No layout, an unknown one and "per_person" all print the default.
const crane = person("Crane", "Lena", "H", [R("TP"), R("TS", 8), R("GS"), R("TC", 8), R("TC", 7)]);
same("Q1: no layout is per_person", lines(crane), ["TC7+GS+TP|H|Crane, Lena", "TC8+TS8|H|"]);
same("Q2: \"per_person\" is per_person", buildEmployeeRows(crane, "per_person").map(code), ["TC7+GS+TP|H|Crane, Lena", "TC8+TS8|H|"]);
same("Q3: cms209Model with no layout is per_person", cms209Model({ employees: [crane] }).blocks.map(b => b.map(code)), [["TC7+GS+TP|H|Crane, Lena", "TC8+TS8|H|"]]);
const { storedCms209Layout, cleanCms209Layout } = await import("../shared/cms209Layout.ts");
ok("Q4: a stored NULL, '' or anything but 'per_position' reads per_person", [null, undefined, "", "PER_POSITION", "per person", 1].every((v) => storedCms209Layout(v) === "per_person") && storedCms209Layout("per_position") === "per_position");
ok("Q5: the admin route takes per_position, per_person or null, and refuses anything else",
  cleanCms209Layout("per_position").ok && cleanCms209Layout("per_person").ok && cleanCms209Layout(null).ok && !cleanCms209Layout("").ok && !cleanCms209Layout("x").ok && !cleanCms209Layout(undefined).ok);

// L: every field the fill writes is on the official template, for all 14 lines (row 7's GS box is "CG1 row7" there).
const { cms209RowFields, CMS209_ROWS_PER_SHEET } = await import("../server/pdfReport.ts");
const { PDFDocument } = await import("pdf-lib");
const { readFileSync } = await import("node:fs");
const tpl = await PDFDocument.load(readFileSync(new URL("../server/data/cms-209-template.pdf", import.meta.url)));
const onTemplate = new Set(tpl.getForm().getFields().map((f) => f.getName()));
const missingFields = [];
for (let n = 1; n <= CMS209_ROWS_PER_SHEET; n++) for (const name of Object.values(cms209RowFields(n))) if (!onTemplate.has(name)) missingFields.push(name);
ok("L1: all 14 lines x 10 columns name a field the template has", missingFields.length === 0, missingFields.join(" | "));
ok("L2: row 7's GS goes to the box the template calls CG1 row7", cms209RowFields(7).gs === "CG1 row7" && onTemplate.has("CG1 row7") && !onTemplate.has("GS1 row7"));

console.log(`\n${fail === 0 ? "ALL PASS" : fail + " FAILED"} (${pass} passed)`);
process.exit(fail === 0 ? 0 : 1);
