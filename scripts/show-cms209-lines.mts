// Prints the CMS 209 lines cms209Model gives one made-up person (TC 7, TC 8, TS 8, GS, TP; highest H), one line per row as
// "positions|M or H|name". Run from a checkout: npx tsx scripts/show-cms209-lines.mts. Shows one checkout's layout beside
// another's (verify-cms209-personnel.mjs case F3 is the assertion: two lines, H on both).
import { cms209Model } from "../server/pdfReport";

const m = cms209Model({
  medicalDirectorName: "",
  employees: [{
    last_name: "Crane", first_name: "Lena", middle_initial: null, highest_complexity: "H", performs_testing: 1, qualifications_text: null,
    roles: [{ role: "TP", specialty_number: null }, { role: "TS", specialty_number: 8 }, { role: "GS", specialty_number: null }, { role: "TC", specialty_number: 8 }, { role: "TC", specialty_number: 7 }],
  }],
} as any);
for (const r of m.blocks.flat() as any[]) {
  const pos = [r.ld && "LD", r.cc && "CC", r.tc && `TC${r.tc}`, r.ts && `TS${r.ts}`, r.gs && "GS", r.tp && "TP", r.ctGs && "CT/GS", r.ct && "CT"].filter(Boolean);
  console.log(`${pos.join("+") || "-"}|${r.mh}|${r.name}`);
}
