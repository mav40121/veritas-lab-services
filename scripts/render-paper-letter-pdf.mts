// scripts/render-paper-letter-pdf.mts
// Renders a Letter of Delegation recorded from the director's paper signature (REQ-201, Michael Q106 = 1) with a made-up lab
// and people, and prints its text, so the printed wording can be read. Usage: npx tsx scripts/render-paper-letter-pdf.mts <out.pdf>
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { generateLetterOfDelegationPDF } from "../server/pdfReport";
import { paperSignatureNote } from "../shared/delegationPaperSignature";

const out = process.argv[2] || "paper-letter.pdf";
const letter = {
  id: 1, delegate_name: "Jordan Ellis", position: "general_supervisor", complexity_scope: "high",
  responsibilities_json: JSON.stringify({ gs_orientation_training: true }), status: "active",
  signed_name: "Dr. Riley Moss, MD", signed_at: "2026-12-18T12:00:00.000Z", signed_with: "paper",
  paper_note: paperSignatureNote({ signedName: "Dr. Riley Moss, MD", signedDay: "2026-12-18", location: "Laboratory office, delegation binder", enteredBy: "Morgan Chen", enteredDay: "2026-12-22" }),
};
fs.writeFileSync(out, await generateLetterOfDelegationPDF(letter, { lab_name: "Sample Regional Medical Center", clia_number: "22D0999999" }));
console.log(execFileSync("pdftotext", [out, "-"], { encoding: "utf8" }).replace(/\n{2,}/g, "\n"));
