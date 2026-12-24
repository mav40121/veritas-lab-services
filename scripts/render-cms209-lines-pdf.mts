// Renders a CMS 209 through the real generateCMS209PDF (template fill, one position per line, pages, continuation numbers)
// for made-up people laid out like the worked examples a Lifepoint director sent 12/23: a director holding eight positions,
// a cytotechnologist, a TC and TS on the same specialty, a moderate-only TC in two specialties, testing personnel from
// outside the laboratory, and enough testing personnel to need a continuation sheet. Look at every page it writes.
// Run: npx tsx scripts/render-cms209-lines-pdf.mts <out.pdf>
import { writeFileSync } from "node:fs";
import { generateCMS209PDF } from "../server/pdfReport";

const R = (role: string, s: number | null = null) => ({ role, specialty_number: s });
const p = (last: string, first: string, mh: "M" | "H", roles: { role: string; specialty_number: number | null }[]) => ({
  last_name: last, first_name: first, middle_initial: null, highest_complexity: mh, performs_testing: 1, qualifications_text: null, roles,
});

const input = {
  lab: { lab_name: "Made-up Valley Hospital Laboratory", clia_number: "99D9999999", lab_address_street: "1 Sample Way",
    lab_address_city: "Nowhere", lab_address_state: "TN", lab_address_zip: "00000" },
  medicalDirectorName: "Paul Ardent",
  employees: [
    p("Birch", "Nora", "H", [R("CT")]),
    p("Crane", "Lena", "H", [R("TC", 7), R("TC", 8), R("TS", 8), R("GS"), R("TP")]),
    p("Dale", "Iris", "H", [R("TC", 9), R("TS", 9), R("GS"), R("TP")]),
    p("Ennis", "Kay", "H", [R("TP")]),
    p("Frost", "Vida", "M", [R("TC", 3), R("TC", 4)]),
    p("Gale", "Hope", "M", [R("TP")]),
    p("Hart", "Rob", "M", [R("TP")]),
    // Listed last on purpose: the director's block still comes first.
    p("Ardent", "Paul", "H", [R("LD"), R("CC"), R("TS", 13), R("TS", 14), R("TS", 15), R("TS", 16), R("GS"), R("CT_GS")]),
  ],
  specialties: { 3: "Mycology", 4: "Parasitology", 7: "Chemistry", 8: "Hematology", 9: "Immunohematology", 13: "Dermatopathology" },
};

const buf = await generateCMS209PDF(input as any, null);
const out = process.argv[2] || "cms209_lines.pdf";
writeFileSync(out, buf);
console.log(`PASS: generateCMS209PDF returned ${buf.length} bytes -> ${out}`);
