// scripts/verify-outside-training-import.mts
//
// Parsing and matching receipt for loading outside training records from a learning system's file (B16b; shared/outsideTraining.ts).
// No database. Made-up people and courses only. Run: npx tsx scripts/verify-outside-training-import.mts
import * as ot from "../shared/outsideTraining";
// tsx gives this .ts as CommonJS under an .mts importer on some Node versions
const O: typeof ot = (ot as any).default ?? ot;

let failures = 0;
const check = (name: string, cond: boolean, detail: unknown = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  :: ${JSON.stringify(detail)}`}`); if (!cond) failures++; };
const same = (name: string, got: unknown, want: unknown) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });

// ── The mapping ────────────────────────────────────────────────────────────
const cols = { email: "Email", course: "Course Title", completed: "Completed On", credits: "CEUs", provider: "Provider", expiration: "Expires", link: "Certificate URL" };
const good = O.readOtMapping({ headerRow: 1, dateOrder: "mdy", columns: cols });
check("mapping: email, course and date completed is enough", !!good.mapping && good.mapping.columns.course === "Course Title");
check("mapping: a full name works without an email", !!O.readOtMapping({ headerRow: 1, columns: { name: "Learner", course: "C", completed: "D" } }).mapping);
check("mapping: a first and a last name work without an email", !!O.readOtMapping({ headerRow: 1, columns: { first_name: "F", last_name: "L", course: "C", completed: "D" } }).mapping);
for (const [name, raw] of [
  ["no person", { headerRow: 1, columns: { course: "C", completed: "D" } }],
  ["a first name alone", { headerRow: 1, columns: { first_name: "F", course: "C", completed: "D" } }],
  ["no course", { headerRow: 1, columns: { email: "E", completed: "D" } }],
  ["no date completed", { headerRow: 1, columns: { email: "E", course: "C" } }],
  ["an unknown field", { headerRow: 1, columns: { email: "E", course: "C", completed: "D", patient: "P" } }],
  ["header row 0", { headerRow: 0, columns: { email: "E", course: "C", completed: "D" } }],
  ["a date order that isn't one", { headerRow: 1, dateOrder: "yy", columns: { email: "E", course: "C", completed: "D" } }],
  ["nothing", null],
] as const) check(`mapping refused: ${name}`, !!O.readOtMapping(raw).error, O.readOtMapping(raw));
same("missing columns: the mapped ones the file doesn't have", O.missingOtColumns(good.mapping!, ["Email", "Course Title", "Completed On"]).sort(), ["CEUs", "Certificate URL", "Expires", "Provider"]);

// ── Patient columns: the QC rule, except the staff member's own name and email ──
for (const h of ["Name", "Full Name", "Last Name", "FIRST NAME", "Email", "E-mail", "Email Address"]) check(`kept: ${h}`, O.trainingPatientColumn(["Course", h]) === null, O.trainingPatientColumn(["Course", h]));
for (const h of ["Patient Name", "PatientID", "MRN", "DOB", "Date of Birth", "SSN", "Accession Number", "Encounter", "Sex", "Age"]) check(`refused: ${h}`, O.trainingPatientColumn(["Course", h]) === h, O.trainingPatientColumn(["Course", h]));

// ── Dates and credits ──────────────────────────────────────────────────────
same("dates: Excel date, ISO, US, with a time, 8 digits, text month", [
  O.readOtDate({ date: "2026-03-02", time: "" }, "mdy", "d"), O.readOtDate("2026-03-02", "mdy", "d"), O.readOtDate("3/2/2026", "mdy", "d"), O.readOtDate("2026-03-02T14:30:00Z", "mdy", "d"),
  O.readOtDate("03/02/2026 2:30 PM", "mdy", "d"), O.readOtDate(20260302, "mdy", "d"), O.readOtDate("Mar 2, 2026", "mdy", "d"), O.readOtDate("2/3/2026", "dmy", "d"),
].map((r: any) => r?.date), Array(8).fill("2026-03-02"));
check("dates: blank is no date", O.readOtDate("  ", "mdy", "d") === null && O.readOtDate(null, "mdy", "d") === null);
for (const v of ["13/45/2026", "soon", 46000, { error: "#REF!" }, "1/2/1900"]) check(`dates: refused ${JSON.stringify(v)}`, !!(O.readOtDate(v as any, "mdy", "date completed") as any)?.error, O.readOtDate(v as any, "mdy", "d"));
same("credits: blank, numbers, number text", ["", 1.5, "2", " 0.75 ", ".5", 0].map((v) => (O.readOtCredits(v as any) as any).value), [null, 1.5, 2, 0.75, 0.5, 0]);
for (const v of ["-1", "1.5 CE", "one", "1,5", 5000, { error: "#N/A" }]) check(`credits: refused ${JSON.stringify(v)}`, "error" in O.readOtCredits(v as any));

// ── People ─────────────────────────────────────────────────────────────────
same("names: Last, First reads first name first", O.fileNameKey("Doe,  Jane Q."), "jane q doe");
same("roster names: with and without the middle initial", O.rosterNameKeys("Jane", "Q", "Doe"), ["jane doe", "jane q doe"]);
same("person key: email first, else name", [O.otPersonKey(" Jane.Doe@Example.test ", "Jane Doe"), O.otPersonKey("", "Doe, Jane")], ["e:jane.doe@example.test", "n:jane doe"]);
same("choices: read, and refused when malformed", [O.readOtChoices({ "e:a@x.test": 4, "n:b c": 0 }).choices, !!O.readOtChoices({ "x:a": 1 }).error, !!O.readOtChoices({ "e:a": -1 }).error, O.readOtChoices(undefined).choices], [{ "e:a@x.test": 4, "n:b c": 0 }, true, true, {}]);

// ── The plan ───────────────────────────────────────────────────────────────
const roster: ot.OtRosterPerson[] = [
  { id: 1, name: "Jane Q Doe", first: "Jane", middle: "Q", last: "Doe", emails: ["jane.doe@example.test"] },
  { id: 2, name: "Sam Roe", first: "Sam", middle: null, last: "Roe", emails: [] },
  { id: 3, name: "Lee Park", first: "Lee", middle: null, last: "Park", emails: ["shared@example.test"] },
  { id: 4, name: "Lee Park", first: "Lee", middle: null, last: "Park", emails: ["shared@example.test"] },
  { id: 5, name: "Ana Diaz", first: "Ana", middle: null, last: "Diaz", emails: [] },
];
const row = (n: number, o: Partial<ot.OtRawRow>): ot.OtRawRow => ({ row: n, email: "", name: "", course: "Made-up Hematology Review", provider: "Made-up Provider", completed: { date: "2026-02-01" }, credits: { value: 1.5 }, expiration: null, link: "", ...o });
const rows: ot.OtRawRow[] = [
  row(2, { email: "JANE.DOE@example.test", name: "Someone Else" }),                      // by email, whatever the name says
  row(3, { name: "Roe, Sam" }),                                                            // by exact name, Last, First
  row(4, { name: "Sam  roe", course: "Made-up Coag Update" }),                             // by name, case and spaces aside
  row(5, { name: "Lee Park" }),                                                            // two people: choose
  row(6, { email: "shared@example.test" }),                                                // email of two people: choose
  row(7, { name: "Pat Unknown", email: "pat@example.test" }),                              // nobody: choose
  row(8, { name: "Roe, Sam" }),                                                            // twin of row 3
  row(9, { name: "Ana Diaz", course: "Made-up Safety" }),                                  // on file already
  row(10, { name: "Ana Diaz", course: "" }),                                               // no course
  row(11, { name: "Ana Diaz", completed: null }),                                          // no date
  row(12, { name: "Ana Diaz", completed: { date: "2026-12-31" } }),                        // after today
  row(13, { name: "Ana Diaz", credits: { error: "The credits \"x\" aren't a number." } }), // bad credits
  row(14, { name: "Ana Diaz", expiration: { date: "2026-01-01" } }),                       // expires before completed
  row(15, { name: "Ana Diaz", link: "ftp://example.test/cert" }),                          // not a web address
  row(16, { name: "", email: "" }),                                                        // no person
  row(17, { name: "Jane Doe", course: "Made-up Blood Bank", credits: { value: null }, link: "https://example.test/c/17", expiration: { date: "2028-02-01" } }),
  row(18, { name: "Jane Q. Doe", course: "Made-up Micro" }),                               // middle initial with a period
];
const existing: ot.OtExisting[] = [{ id: 90, employee_id: 5, title: "made-up  SAFETY", activity_date: "2026-02-01" }];
const p1 = O.planOtImport(rows, roster, existing, {}, "2026-12-03");
const by = (p: ot.OtPlan, n: number) => p.rows.find((r) => r.row === n)!;
check("plan: by email first", by(p1, 2).outcome === "ready" && by(p1, 2).employee_id === 1 && by(p1, 2).matched_by === "email");
check("plan: by exact name, Last, First", by(p1, 3).outcome === "ready" && by(p1, 3).employee_id === 2 && by(p1, 3).matched_by === "name");
check("plan: by name, case and spaces aside", by(p1, 4).outcome === "ready" && by(p1, 4).employee_id === 2);
check("plan: a name two people have is never guessed", by(p1, 5).outcome === "unplaced" && by(p1, 5).employee_id === null && /matches 2 people/.test(by(p1, 5).reason!), by(p1, 5));
check("plan: an email two people have is never guessed", by(p1, 6).outcome === "unplaced" && /matches 2 people/.test(by(p1, 6).reason!), by(p1, 6));
check("plan: someone on nobody's row is listed to choose", by(p1, 7).outcome === "unplaced" && /isn't matched to anyone/.test(by(p1, 7).reason!), by(p1, 7));
check("plan: twice in the file is a duplicate", by(p1, 8).outcome === "duplicate" && /row 3/.test(by(p1, 8).reason!), by(p1, 8));
check("plan: on file already (course case and spaces aside, same date) is a duplicate", by(p1, 9).outcome === "duplicate" && /already has/.test(by(p1, 9).reason!), by(p1, 9));
check("plan: no course", /no course/.test(by(p1, 10).reason!));
check("plan: no date completed", /no date completed/.test(by(p1, 11).reason!));
check("plan: a date after today", /after today/.test(by(p1, 12).reason!));
check("plan: credits that aren't a number", /aren't a number/.test(by(p1, 13).reason!));
check("plan: expiration before the date completed", /before the date completed/.test(by(p1, 14).reason!));
check("plan: a link that isn't a web address", /web address/.test(by(p1, 15).reason!));
check("plan: no person", /no person/.test(by(p1, 16).reason!));
check("plan: blank credits are allowed, and the link and expiration carried", by(p1, 17).outcome === "ready" && by(p1, 17).credits === null && by(p1, 17).link === "https://example.test/c/17" && by(p1, 17).expiration === "2028-02-01");
check("plan: a middle initial written with a period", by(p1, 18).outcome === "ready" && by(p1, 18).employee_id === 1);
same("plan: counts", p1.counts, { ready: 5, duplicate: 2, unplaced: 10 });
same("plan: the people to choose, with why and the candidates", p1.people.map((p) => [p.key, p.why, p.candidates, p.chosen, p.rows]), [
  ["n:lee park", "several", [3, 4], null, 1], ["e:pat@example.test", "none", [], null, 1], ["e:shared@example.test", "several", [3, 4], null, 1],
]);

// With choices: a person chosen, and one left out. A chosen id not on the active roster is ignored.
const p2 = O.planOtImport(rows, roster, existing, { "n:lee park": 4, "e:shared@example.test": 0, "e:pat@example.test": 999 }, "2026-12-03");
check("choices: the chosen person is used", by(p2, 5).outcome === "ready" && by(p2, 5).employee_id === 4 && by(p2, 5).matched_by === "chosen");
check("choices: a person left out stays out, with the reason", by(p2, 6).outcome === "unplaced" && /left out/.test(by(p2, 6).reason!));
check("choices: an id not on the active roster is not taken", by(p2, 7).outcome === "unplaced" && by(p2, 7).employee_id === null);
same("choices: counts", p2.counts, { ready: 6, duplicate: 2, unplaced: 9 });
check("choices: the list keeps the chosen ones, marked", p2.people.find((p) => p.key === "n:lee park")?.chosen === 4 && p2.people.find((p) => p.key === "e:shared@example.test")?.chosen === 0);

// The same plan twice is the same plan (the import re-checks the preview's counts).
same("plan: the same input plans the same", O.planOtImport(rows, roster, existing, {}, "2026-12-03").counts, p1.counts);

// ── Reading a sheet ────────────────────────────────────────────────────────
const grid: any[][] = [
  ["Made-up LMS export"],
  ["First", "Last", "Course", "Done", "Hours"],
  ["Sam", "Roe", "Made-up Lab Safety", { date: "2026-01-05", time: "" }, 2],
  [],
  ["", "", "", "", ""],
  ["Ana", "Diaz", "Made-up Lab Safety", "1/6/2026", "1.25"],
];
const m = O.readOtMapping({ headerRow: 2, dateOrder: "mdy", columns: { first_name: "First", last_name: "Last", course: "Course", completed: "Done", credits: "Hours" } }).mapping!;
const read = O.readOtRows(grid, ["First", "Last", "Course", "Done", "Hours"], m);
same("sheet: rows under the header, blank ones skipped, row numbers as the file shows", read.map((r) => [r.row, r.name, r.course, (r.completed as any).date, (r.credits as any).value]), [
  [3, "Sam Roe", "Made-up Lab Safety", "2026-01-05", 2], [6, "Ana Diaz", "Made-up Lab Safety", "2026-01-06", 1.25],
]);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
