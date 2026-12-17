// scripts/verify-nys-competency-banner.mjs
//
// NYS build PR 0 (Michael Q53 = 1, 2026-12-17). The VeritaStaff NYS competency banner must say what the CLEP General
// Systems Standards (effective 2026-02-12) Human Resources Standard of Practice 8 says, and nothing it doesn't:
//   "Competency assessments must be performed at least semiannually during the first year the individual tests patient
//    specimens and annually thereafter. If there is a change to the test method or instrument, that causes testing
//    personnel to alter their test process, competency must be reevaluated and documented prior to reporting patient
//    test results ... Competency assessments of testing personnel must be performed at the site where personnel perform
//    their job."  Regulatory authority: 10 NYCRR subdivision 58-1.2(d).
// The text before this PR said "within 6 months of hire and a biennial (every 2 years) re-evaluation" and cited 58-1.10,
// none of which is in the standard. Reads the page source and fails on any drift.
// Run: node scripts/verify-nys-competency-banner.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = fs.readFileSync(path.join(root, "client/src/pages/VeritaStaffAppPage.tsx"), "utf8");
let failures = 0;
const check = (name, cond, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

const start = src.indexOf('data-testid="nys-competency-banner"');
check("banner found by its test id", start > 0);
const end = start > 0 ? src.indexOf("      )}", start) : -1; // the banner's closing "      )}"
check("banner's end found", end > start);
const block = start > 0 && end > start ? src.slice(start, end) : "";
const text = block.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

for (const phrase of [
  "CLEP Human Resources Standard of Practice 8",
  "10 NYCRR 58-1.2(d)",
  "at least semiannually during the first year the person tests patient specimens and annually thereafter",
  "at the site where they work",
  "change to the test method or instrument that alters their test process",
  "reevaluated and documented before they report patient results",
]) check(`says: "${phrase}"`, text.includes(phrase));

for (const wrong of ["biennial", "every 2 years", "58-1.10", "within 6 months of hire", "In addition to CLIA"]) {
  check(`does not say: "${wrong}"`, !text.toLowerCase().includes(wrong.toLowerCase()));
}
check("no em dash in the banner", !text.includes("—"));
check("shown when NYS applies by box or jurisdiction (labIsNys)", src.includes("{labIsNys(lab) && employee.performs_testing === 1 && ("));
// What the page SHOWS reads labIsNys; only the Lab Setup form keeps the stored box (includesNys: lab.includes_nys === 1),
// because the form must send the lab's own value back unchanged.
const displayReads = src.split("\n").filter((l) => /includes_nys/.test(l) && !/includesNys:\s*lab\??\.includes_nys === 1/.test(l)
  && !/^\s*(includes_nys: number;|\/\/)/.test(l) && !/Pick<Lab, "includes_nys"/.test(l) && !/lab\?\.includes_nys === 1 \|\|/.test(l));
check("no display reads the box alone (all go through labIsNys)", displayReads.length === 0, displayReads.map((l) => l.trim()).join(" | "));

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
