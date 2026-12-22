// scripts/verify-delegation-complexity-label.mts
// REQ-201 (Redington 2026-12-22, Michael Q105 = 1): a general supervisor's high complexity Letter of Delegation reads
// "High complexity", never "High complexity (covers moderate)", on the Delegations tab and on the printed letter. The
// technical supervisor keeps "covers moderate". What a delegate may do (positionCoversComplexity) is unchanged.
// Run: npx tsx scripts/verify-delegation-complexity-label.mts   (needs pdftotext on PATH for the PDF checks)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { delegationComplexityLabel } from "../shared/delegationComplexityLabel";
import { complexityLabel, positionCoversComplexity } from "../server/directorDelegation";
import { generateLetterOfDelegationPDF } from "../server/pdfReport";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!cond) failures++; };

check("GS high reads 'High complexity'", delegationComplexityLabel("high", "general_supervisor") === "High complexity");
check("TS high keeps 'High complexity (covers moderate)'", delegationComplexityLabel("high", "technical_supervisor") === "High complexity (covers moderate)");
check("TC moderate reads 'Moderate complexity'", delegationComplexityLabel("moderate", "technical_consultant") === "Moderate complexity");
check("clinical consultant high and no position keep the old wording", delegationComplexityLabel("high", "clinical_consultant") === "High complexity (covers moderate)" && delegationComplexityLabel("high") === "High complexity (covers moderate)");
check("an unknown scope is shown as stored", delegationComplexityLabel("other", "general_supervisor") === "other");
check("the server's complexityLabel is the same rule", complexityLabel("high", "general_supervisor") === "High complexity" && complexityLabel("high", "technical_supervisor") === "High complexity (covers moderate)" && complexityLabel("moderate") === "Moderate complexity");
check("what a delegate may do is unchanged", positionCoversComplexity("general_supervisor", "moderate") === true && positionCoversComplexity("general_supervisor", "high") === true
  && positionCoversComplexity("technical_consultant", "high") === false && positionCoversComplexity("technical_supervisor", "moderate") === true);

const lab = { lab_name: "Sample Regional Medical Center", clia_number: "22D0999999" };
const letter = (position: string) => ({ id: 1, delegate_name: "Jordan Ellis", position, complexity_scope: "high", responsibilities_json: JSON.stringify({ gs_orientation_training: true }), status: "draft" });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lod-label-"));
for (const [position, want, not] of [["general_supervisor", "High complexity", "covers moderate"], ["technical_supervisor", "High complexity (covers moderate)", ""]] as const) {
  const pdf = await generateLetterOfDelegationPDF(letter(position), lab);
  const f = path.join(dir, `${position}.pdf`);
  fs.writeFileSync(f, pdf);
  const text = execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
  check(`printed ${position} letter reads "${want}"${not ? ` and not "${not}"` : ""}`, text.includes(want) && (!not || !text.includes(not)), text.match(/High complexity[^.]{0,40}/)?.[0] || "no complexity line");
}
console.log(`PDFs in ${dir}`);
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
