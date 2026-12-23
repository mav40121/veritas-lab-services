// scripts/verify-state-registry.mts
// Pins VeritaLab's State Laboratory Licensure Registry seed (server/stateRegistryData.ts) after the 2026-12-22 re-verification:
// Lifepoint reported that VeritaLab said Tennessee needs no state laboratory license, and the 36 states plus DC on the bulk
// "CLIA only" list had never been checked one by one. Every jurisdiction appears once, the states that license laboratories
// say so, the states that license some laboratories only are 'limited' with their scope in the notes, the repealed programs
// read 'no' with the repeal named, and every row that isn't plain CLIA-only carries its source. Exits non-zero on any failure.
//   npx tsx scripts/verify-state-registry.mts
import { STATE_REGISTRY_SEED as rows } from "../server/stateRegistryData";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!ok) failures++; };
const by = new Map(rows.map((r) => [r.state_code, r]));
const is = (code: string, v: string) => by.get(code)?.licensure_required === v;

const codes = rows.map((r) => r.state_code);
check("51 jurisdictions (50 states and DC), each once", rows.length === 51 && new Set(codes).size === 51, `${rows.length} rows, ${new Set(codes).size} codes`);
const LICENSE = ["CA", "CT", "DC", "HI", "ID", "MD", "NJ", "NV", "PA", "TN"];
check("states that license laboratories say so (Tennessee among them)", LICENSE.every((c) => is(c, "yes")), LICENSE.filter((c) => !is(c, "yes")).join(","));
check("Tennessee names the Medical Laboratory Board, form PH-1020 and its law", /Medical Laboratory Board/.test(by.get("TN")!.authority_name || "") && /PH-1020/.test(by.get("TN")!.application_form_name || "") && /68-29-111/.test(by.get("TN")!.source_citation || ""));
const LIMITED = ["AL", "KY", "MA", "ME", "NH", "RI", "UT", "WV"];
check("states that license some laboratories only are 'limited'", LIMITED.every((c) => is(c, "limited")), LIMITED.filter((c) => !is(c, "limited")).join(","));
check("Massachusetts, Rhode Island, Kentucky and Maine say hospital laboratories are not required",
  ["MA", "RI", "KY", "ME"].every((c) => /^Hospital laboratories: not required\./.test(by.get(c)!.notes || "")) && /hospitals licensed by the Cabinet are exempt/.test(by.get("KY")!.notes || "") && /operated in a hospital licensed by the State are exempt/.test(by.get("ME")!.notes || ""));
check("the CMS-exempt states stay exempt", is("NY", "exempt") && is("WA", "exempt"));
check("law and practice disagree, or nothing confirmed: Arizona, Illinois, New Mexico say Verify", ["AZ", "IL", "NM"].every((c) => is(c, "unknown")));
check("repealed programs read CLIA only with the repeal named (Florida, Georgia, Wyoming, Michigan, Oregon)",
  ["FL", "GA", "WY", "MI", "OR"].every((c) => is(c, "no") && /repeal/i.test(by.get(c)!.notes || "")));
check("Georgia no longer claims a personnel license", !/separately licenses clinical laboratory PERSONNEL/.test(by.get("GA")!.notes || ""));
check("Texas and Kansas are no longer 'unknown'", is("TX", "no") && is("KS", "no"));
check("every 'yes', 'limited' or 'unknown' row has an agency, notes and a source",
  rows.filter((r) => r.licensure_required !== "no" && r.licensure_required !== "exempt").every((r) => r.authority_name && r.notes && r.source_citation),
  rows.filter((r) => r.licensure_required !== "no" && r.licensure_required !== "exempt" && !(r.authority_name && r.notes && r.source_citation)).map((r) => r.state_code).join(","));
check("every row that is not plain CLIA-only opens with its hospital answer",
  rows.filter((r) => r.licensure_required !== "no" || ["FL", "OR"].includes(r.state_code)).every((r) => /^Hospital laboratories: /.test(r.notes || "")),
  rows.filter((r) => (r.licensure_required !== "no" || ["FL", "OR"].includes(r.state_code)) && !/^Hospital laboratories: /.test(r.notes || "")).map((r) => r.state_code).join(","));
check("Massachusetts cites M.G.L. c. 111D § 4 and the Clinical Laboratory Program", /111D §§ 1, 4, 5/.test(by.get("MA")!.source_citation || "") && /Clinical Laboratory Program/.test(by.get("MA")!.authority_name || ""));
check("Oregon reads CLIA only since January 1, 2026 (SB 844)", is("OR", "no") && /SB 844/.test(by.get("OR")!.notes || ""));
check("Tennessee says it licenses technologists and technicians", /Tennessee also licenses laboratory personnel: directors, supervisors, technologists and technicians/.test(by.get("TN")!.notes || "") && !/Pub\. Ch\. 495/.test(by.get("TN")!.notes || ""));
check("DC, Rhode Island and Georgia say personnel licensing was repealed, with dates", /repealed effective July 19, 2024/.test(by.get("DC")!.notes || "") && /June 30, 2015/.test(by.get("RI")!.notes || "") && /national certification examination/.test(by.get("RI")!.notes || "") && /July 1, 2021/.test(by.get("GA")!.notes || ""));
check("the personnel-licensing states each cite their law", [["CA", /laboratory personnel/], ["FL", /483\.8/], ["HI", /personnel/], ["LA", /37:1318/], ["MT", /37-34-301/], ["NV", /NAC 652\.470/], ["NY", /8602, 8603/], ["ND", /43-48-02/], ["WV", /16-5J-10/]].every(([c, re]) => (re as RegExp).test(by.get(c as string)!.notes || "")));
check("every row has a last-verified date", rows.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.last_verified || "")));
check("no em dashes in any public text", rows.every((r) => !/\u2014/.test(JSON.stringify(r))));
const counts = rows.reduce((m: Record<string, number>, r) => { m[r.licensure_required] = (m[r.licensure_required] || 0) + 1; return m; }, {});
console.log("   counts:", JSON.stringify(counts));
console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
