// scripts/verify-nys-fpf-rules.mts
//
// Receipt for shared/nysFpf.ts (NYS CLEP PR 4, Michael 2026-12-18, Q78 = 1): the code lists against NYS's own workbook (the
// hidden "dropdown" sheet of server/data/NYSFPF02102023.xlsx and the ranges the FPF sheet's 8 x14 validations point at), the
// validator, the row order, the supervisory and department defaults, the license number from a CQ, the date serial, the years
// experience cell and the file name. Known inputs, expected outputs worked by hand.
// Run: npx tsx scripts/verify-nys-fpf-rules.mts   (exits 1 on any FAIL)
import fs from "node:fs";
import JSZip from "jszip";
import {
  NYS_FPF_DEGREES, NYS_FPF_EDUCATION_LOCATIONS, NYS_FPF_HOURS, NYS_FPF_JOB_TITLES, NYS_FPF_LICENSE_TYPES, NYS_FPF_SUPERVISORY,
  NYS_FPF_YEARS_EXPERIENCE, NYS_FPF_DEGREE_LABEL, NYS_FPF_JOB_TITLE_LABEL, NYS_FPF_LICENSE_TYPE_LABEL, cleanNysFpf, fpfDepartmentDefault,
  fpfEffective, fpfExcelSerial, fpfSupervisoryDefault, fpfYearsCell, nysFpfFileName, orderFpfRows,
} from "../shared/nysFpf";

let fails = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  :: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) fails++;
};

// ── 1. The lists, read from NYS's workbook ───────────────────────────────────────────────────────────────────────────────
const zip = await JSZip.loadAsync(fs.readFileSync("server/data/NYSFPF02102023.xlsx"));
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const shared = Array.from((await zip.file("xl/sharedStrings.xml")!.async("string")).matchAll(/<si>([\s\S]*?)<\/si>/g)).map((m) => unxml(m[1].replace(/<[^>]+>/g, "")));
const dropdown = await zip.file("xl/worksheets/sheet7.xml")!.async("string");
const cell = new Map<string, string>();
for (const m of dropdown.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
  const v = /<v>([\s\S]*?)<\/v>/.exec(m[3] ?? "")?.[1];
  if (v !== undefined) cell.set(m[1], m[2].includes('t="s"') ? shared[Number(v)] : v);
}
const fpf = await zip.file("xl/worksheets/sheet6.xml")!.async("string");
const validations = Array.from(fpf.matchAll(/<x14:dataValidation [\s\S]*?<xm:f>dropdown!\$([A-Z])\$(\d+):\$[A-Z]\$(\d+)<\/xm:f>[\s\S]*?<xm:sqref>([^<]*)<\/xm:sqref>/g))
  .map((m) => ({ col: m[1], from: Number(m[2]), to: Number(m[3]), sqref: m[4] }));
/** The non-blank values a validation on the given FPF column offers, read from the dropdown sheet's range it points at. */
const listFor = (fpfColumn: string) => {
  const v = validations.find((x) => x.sqref.split(" ").includes(`${fpfColumn}15:${fpfColumn}1048576`));
  if (!v) return null;
  const out: string[] = [];
  for (let r = v.from; r <= v.to; r++) { const c = cell.get(`${v.col}${r}`); if (c !== undefined && c !== "") out.push(c); }
  return out;
};
eq("1a. the FPF sheet carries 8 x14 data validations", validations.length, 8);
eq("1b. Degree (column C) is the dropdown sheet's Degree list", listFor("C"), [...NYS_FPF_DEGREES]);
eq("1c. F/D (column F) is EDwhere", listFor("F"), [...NYS_FPF_EDUCATION_LOCATIONS]);
eq("1d. Years experience (column G) is YRS EXP", listFor("G"), [...NYS_FPF_YEARS_EXPERIENCE]);
eq("1e. Job title (column H) is JobTitle, 35 codes", listFor("H"), [...NYS_FPF_JOB_TITLES]);
eq("1f. Supervisory functions (column J) is Supervisor", listFor("J"), [...NYS_FPF_SUPERVISORY]);
eq("1g. Hours (column Q) is HRS", listFor("Q"), [...NYS_FPF_HOURS]);
eq("1h. License type (column T) is NYSlicense, 26 codes", listFor("T"), [...NYS_FPF_LICENSE_TYPES]);
eq("1i. the eighth validation is the surveyor's Approved as (column U), which VeritaStaff never writes", validations.filter((v) => v.sqref.includes("U15:U1048576")).length, 1);
eq("1j. headings on the dropdown sheet", ["A1", "B1", "C1", "D1", "D7", "E1", "G1"].map((r) => cell.get(r)), ["Degree", "EDwhere", "JobTitle", "Supervisor", "HRS", "NYSlicense", "YRS EXP"]);
eq("1k. every code has a label for the screen; no label carries an em dash",
  [NYS_FPF_DEGREES.every((c) => NYS_FPF_DEGREE_LABEL[c]), NYS_FPF_JOB_TITLES.every((c) => NYS_FPF_JOB_TITLE_LABEL[c]), NYS_FPF_LICENSE_TYPES.every((c) => NYS_FPF_LICENSE_TYPE_LABEL[c]),
    [...Object.values(NYS_FPF_DEGREE_LABEL), ...Object.values(NYS_FPF_JOB_TITLE_LABEL), ...Object.values(NYS_FPF_LICENSE_TYPE_LABEL)].some((l) => l.includes("—"))],
  [true, true, true, false]);

// ── 2. The validator ─────────────────────────────────────────────────────────────────────────────────────────────────────
const code = (b: any) => { const c = cleanNysFpf(b); return c.ok ? "ok" : `${c.code}:${c.field}`; };
eq("2a. a full row is accepted", code({ degree: "Bach", major: "Medical Technology", degree_year: 2008, education_location: "D", years_experience: ">6",
  fpf_job_title: "MT/S", supervisory: "Y", department: "Chemistry", shift_wd_day: true, employment_hours: "FT", nys_license_type: "CLT", nys_license_number: "012345" }), "ok");
eq("2b. a degree not on the list (BS) names its field", code({ degree: "BS" }), "BAD_CODE:degree");
eq("2c. lower case isn't NYS's code", code({ fpf_job_title: "mt" }), "BAD_CODE:fpf_job_title");
eq("2d. a license type not on the list", code({ nys_license_type: "MLS" }), "BAD_CODE:nys_license_type");
eq("2e. hours, F/D and supervisory are coded too", [code({ employment_hours: "Full" }), code({ education_location: "X" }), code({ supervisory: "yes" })],
  ["BAD_CODE:employment_hours", "BAD_CODE:education_location", "BAD_CODE:supervisory"]);
eq("2f. years experience 7 isn't a code (the form stops at >6)", code({ years_experience: 7 }), "BAD_CODE:years_experience");
const y4 = cleanNysFpf({ years_experience: 4, degree_year: "1999" });
eq("2g. years experience 4 as a number is the code \"4\"; the year as text is the number 1999", y4.ok ? [y4.value.years_experience, y4.value.degree_year] : y4, ["4", 1999]);
eq("2h. a 2-digit year, a 5-digit year and a word are refused", [code({ degree_year: "08" }), code({ degree_year: 20081 }), code({ degree_year: "2008a" })],
  ["BAD_YEAR:degree_year", "BAD_YEAR:degree_year", "BAD_YEAR:degree_year"]);
eq("2i. a major over 60 characters", code({ major: "x".repeat(61) }), "TEXT_TOO_LONG:major");
eq("2j. a license number over 40 characters", code({ nys_license_number: "1".repeat(41) }), "TEXT_TOO_LONG:nys_license_number");
eq("2k. a shift is ticked or not", code({ shift_we_night: "yes" }), "BAD_SHIFT:shift_we_night");
const cleaned = cleanNysFpf({ major: "  Clinical\tLab \n Science ", department: "", supervisory: "", shift_wd_day: 1, shift_we_day: "1", shift_wd_night: false });
eq("2l. text cleaned (tabs and newlines to one space, ends trimmed); blank is not entered; shifts 0 or 1",
  cleaned.ok ? [cleaned.value.major, cleaned.value.department, cleaned.value.supervisory, cleaned.value.shift_wd_day, cleaned.value.shift_we_day, cleaned.value.shift_wd_night] : cleaned,
  ["Clinical Lab Science", null, null, 1, 1, 0]);

// ── 3. Defaults and what the form shows ──────────────────────────────────────────────────────────────────────────────────
eq("3a. supervisory default: LD, TS, GS or TC is Y", [["LD"], ["TS"], ["GS"], ["TC"], ["TP", "TC"]].map((r) => fpfSupervisoryDefault(r)), ["Y", "Y", "Y", "Y", "Y"]);
eq("3b. supervisory default: TP, CC, CT or nothing is N", [["TP"], ["CC"], ["CT"], []].map((r) => fpfSupervisoryDefault(r)), ["N", "N", "N", "N"]);
eq("3c. department default: categories once each, alphabetical, joined with /", fpfDepartmentDefault(["Hematology", "Chemistry", "Hematology", null, " ", "Blood Bank"]), "Blood Bank/Chemistry/Hematology");
eq("3d. department default with no analyzers is blank", fpfDepartmentDefault([]), "");
const d = { supervisory: "Y" as const, department: "Chemistry", cqNumber: "CQ-0001" };
const none = fpfEffective(null, d);
eq("3e. nothing stored: the defaults, and the CQ number with type CQ",
  [none.supervisory, none.supervisory_source, none.department, none.department_source, none.nys_license_number, none.license_number_source, none.nys_license_type, none.license_type_source],
  ["Y", "default", "Chemistry", "default", "CQ-0001", "cq", "CQ", "cq"]);
const stored = fpfEffective({ supervisory: "N", department: "Microbiology", nys_license_number: "LIC-9", nys_license_type: "CLT" }, d);
eq("3f. a stored value wins over every default",
  [stored.supervisory, stored.supervisory_source, stored.department, stored.department_source, stored.nys_license_number, stored.license_number_source, stored.nys_license_type, stored.license_type_source],
  ["N", "entered", "Microbiology", "entered", "LIC-9", "entered", "CLT", "entered"]);
const typeOnly = fpfEffective({ supervisory: null, department: null, nys_license_number: null, nys_license_type: "MD" }, d);
eq("3g. a stored type with no number: the CQ number fills the number, the stored type stays", [typeOnly.nys_license_number, typeOnly.nys_license_type, typeOnly.license_type_source], ["CQ-0001", "MD", "entered"]);
const noCq = fpfEffective(null, { supervisory: "N", department: "", cqNumber: null });
eq("3h. no CQ and nothing stored: number and type blank, department none", [noCq.nys_license_number, noCq.nys_license_type, noCq.license_number_source, noCq.department_source], ["", "", "none", "none"]);

// ── 4. Row order ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const people = [
  { id: 1, last_name: "Zeta", first_name: "Ann", fpf_job_title: "MT" },
  { id: 2, last_name: "Young", first_name: "Bo", fpf_job_title: "AD/S" },
  { id: 3, last_name: "Adams", first_name: "Cy", fpf_job_title: null },
  { id: 4, last_name: "Brown", first_name: "Di", fpf_job_title: "DI/S" },
  { id: 5, last_name: "baker", first_name: "Ed", fpf_job_title: "AD" },
  { id: 6, last_name: "Cole", first_name: "Fay", fpf_job_title: "QSM" },
  { id: 7, last_name: "Able", first_name: "Gus", fpf_job_title: "MLT" },
  { id: 8, last_name: "Able", first_name: "Al", fpf_job_title: "CONS" },
  { id: 9, last_name: "Aaron", first_name: "Hal", fpf_job_title: null },
];
eq("4a. DI/S first, then AD and AD/S by last name (case aside), then every other code by last then first name, no code last",
  orderFpfRows(people).map((p) => p.id), [4, 5, 2, 8, 7, 6, 1, 9, 3]);

// ── 5. Cells ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
eq("5a. years experience: 1 to 6 are numbers, <1 and >6 text, blank nothing", ["<1", "1", "6", ">6", null].map((v) => fpfYearsCell(v)), ["<1", 1, 6, ">6", null]);
eq("5b. Excel date serials: 1900-03-01 is 61, 2019-03-15 is 43539, 2024-02-29 is 45351", ["1900-03-01", "2019-03-15", "2024-02-29"].map((v) => fpfExcelSerial(v)), [61, 43539, 45351]);
eq("5c. not a calendar day: no serial", ["2023-02-29", "03/15/2019", "", null].map((v) => fpfExcelSerial(v)), [null, null, null, null]);
eq("5d. the file name: NYS_Facility_Personnel_Form_<lab name>_<date>.xlsx, the name reduced to safe characters",
  [nysFpfFileName("St. Mary's Hospital Lab", "2026-12-18"), nysFpfFileName("  ", "2026-12-18")],
  ["NYS_Facility_Personnel_Form_St_Mary_s_Hospital_Lab_2026-12-18.xlsx", "NYS_Facility_Personnel_Form_Laboratory_2026-12-18.xlsx"]);

console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);
