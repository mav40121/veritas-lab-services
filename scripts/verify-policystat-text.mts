// scripts/verify-policystat-text.mts
//
// Receipt for shared/policyStatText.ts (Michael 2026-12-28, option 1): a PolicyStat document's approval count is its
// Approval Signatures table's rows, never the date in each page footer, and a title the export cut off is read from the
// page footer. Made-up text only, in the shape pdftotext -layout gives; no customer file.
// Run: npx tsx scripts/verify-policystat-text.mts

import { isPolicyStatFooterLine, policyStatApprovalRows, policyStatPrintedTitle } from "../shared/policyStatText";

let failures = 0;
const check = (name: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (!cond) failures++;
};

const FULL = "Made-up Specimen Rejection and Recollection Procedure for the Core Laboratory";
const footer = (page: number, of: number, title = FULL) =>
  `${title}. Retrieved 12/2026. Official copy at https://made-up.policystat.com/policy/90000001/. Copyright 2026 Page ${page} of ${of}`;
const doc = [
  "Made-up Health",
  "Current Status: Active                                  PolicyStat ID: 90000001",
  "Origination: 03/2019        Owner: Made Up Owner: Lab Manager",
  "Effective: 11/2026          Policy Area: Laboratory - Made-up Chemistry",
  "Approved: 11/2026",
  "Next Review: 11/2028",
  FULL,
  "Made-up procedure text, version history aside.",
  footer(1, 3),
  "\f",
  "More made-up text.",
  footer(2, 3),
  "\f",
  "Approval Signatures",
  "Step Description          Approver                                   Date",
  "Medical Director          Made Up Approver: Medical Director         11/2026",
  "Laboratory Director       Made Up Second: Lab Director               10/2026",
  "Department Manager        Made Up Third, Manager                     10/2026",
  "                          Made Up Fourth: Supervisor                 09/2026",
  footer(3, 3),
].join("\n");

// Approval rows
check("1a. four table rows, the three footers not counted", policyStatApprovalRows(doc) === 4, String(policyStatApprovalRows(doc)));
const oldRule = (doc.split("Approval Signatures").pop()!.match(/\b\d{1,2}\/\d{4}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b/g) || []).length;
check("1b. the rule before this counted the footer's date too (5)", oldRule === 5, String(oldRule));
const wrapped = doc.replace(footer(3, 3), `${FULL}. Retrieved 12/2026. Official copy at\nhttps://made-up.policystat.com/policy/90000001/. Copyright 2026 Page 3 of 3`);
check("1c. a footer wrapped over two lines still isn't counted", policyStatApprovalRows(wrapped) === 4, String(policyStatApprovalRows(wrapped)));
const twoPages = doc.replace("                          Made Up Fourth", `${footer(3, 4)}\n\f\n                          Made Up Fourth`).replace(footer(3, 3), footer(4, 4));
check("1d. a table over two pages: both footers left out", policyStatApprovalRows(twoPages) === 4, String(policyStatApprovalRows(twoPages)));
check("1e. a full date counts as a row", policyStatApprovalRows("Approval Signatures\nMade Up Approver   11/14/2026\n" + footer(1, 1)) === 1);
check("1f. no table, no rows", policyStatApprovalRows("Made-up text 11/2026\n" + footer(1, 1)) === 0);
check("1g. footer lines are recognized; a table row isn't",
  isPolicyStatFooterLine(footer(1, 2)) && isPolicyStatFooterLine("Page 2 of 9") && !isPolicyStatFooterLine("Medical Director   Made Up Approver   11/2026"));

// Printed title
const cut = "Made-up Specimen Rejection and Recollection Procedu"; // 51 characters, as the export cuts
check("2a. a cut-off file name gets the whole title from the footer", policyStatPrintedTitle(doc, cut) === FULL, String(policyStatPrintedTitle(doc, cut)));
check("2b. a file name that is the whole title gives null (the file's title stands)", policyStatPrintedTitle(doc, FULL) === null);
check("2c. punctuation the export changed doesn't count as cut off", policyStatPrintedTitle(doc.split(FULL).join("Made-up Urine: Culture"), "Made-up Urine_ Culture") === null);
const wrappedTitle = doc.replace(footer(1, 3), `Made-up Specimen Rejection and Recollection Procedure for the\nCore Laboratory. Retrieved 12/2026. Official copy at https://made-up.policystat.com/policy/90000001/. Page 1 of 3`);
check("2d. a footer title wrapped over two lines", policyStatPrintedTitle(wrappedTitle.replace(footer(2, 3), "").replace(footer(3, 3), ""), cut) === FULL);
check("2e. a file name the footer doesn't start with gives null", policyStatPrintedTitle(doc, "Made-up Something Else Entirely") === null);
check("2f. no footer, null", policyStatPrintedTitle("Made-up text only", cut) === null);
const mark = doc.split(FULL).join("Made-up Assay\uFFFD Nasal Panel 736-7805.MOL");
check("2g. a character the PDF's text can't give is left out", policyStatPrintedTitle(mark, "Made-up Assay- Nasal Panel 736-7805-MO") === "Made-up Assay Nasal Panel 736-7805.MOL", String(policyStatPrintedTitle(mark, "Made-up Assay- Nasal Panel 736-7805-MO")));
check("2h. a blank file title gives null", policyStatPrintedTitle(doc, "") === null);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
