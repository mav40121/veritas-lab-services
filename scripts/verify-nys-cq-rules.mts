// scripts/verify-nys-cq-rules.mts
//
// Receipt for shared/nysCq.ts (NYS CLEP PR 3): the renewal deadline (60 days before expiration for a laboratory director,
// 10 NYCRR 58-6.2(c); 45 for a technical director, 58-6.4(d)), the status on each boundary day, a leap year, the 58-6.2(e)
// transition date, the category list, and what a certificate must carry. Known inputs, expected outputs worked by hand.
// Run: npx tsx scripts/verify-nys-cq-rules.mts   (exits 1 on any FAIL)
import {
  NYS_PERMIT_CATEGORIES, NYS_CQ_RENEWAL_LEAD_DAYS, addDays, cleanNysCq, cleanPermitCategories, nysCqCoverage, nysCqRenewalDeadline,
  nysCqStatus, nysLdTransitionOpen, isIsoDay,
} from "../shared/nysCq";

let fails = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  :: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) fails++;
};

// Renewal deadlines, worked by hand. 2027 is not a leap year: 2027-03-01 less 60 days is 2026-12-31 (Feb 28 = 1, Feb 1 = 28,
// Jan 31 = 29, Jan 1 = 59, Dec 31 = 60); less 45 days is 2027-01-15. 2028 is: 2028-03-01 less 60 days is 2028-01-01.
eq("1a. lead days: laboratory director 60, technical director 45", NYS_CQ_RENEWAL_LEAD_DAYS, { LD: 60, TD: 45 });
eq("1b. LD expiring 2027-03-01: apply by 2026-12-31", nysCqRenewalDeadline("LD", "2027-03-01"), "2026-12-31");
eq("1c. TD expiring 2027-03-01: apply by 2027-01-15", nysCqRenewalDeadline("TD", "2027-03-01"), "2027-01-15");
eq("1d. LD expiring 2028-03-01 (leap year): apply by 2028-01-01", nysCqRenewalDeadline("LD", "2028-03-01"), "2028-01-01");
eq("1e. TD expiring 2028-03-01 (leap year): apply by 2028-01-16", nysCqRenewalDeadline("TD", "2028-03-01"), "2028-01-16");
eq("1f. LD expiring 2027-01-31: apply by 2026-12-02", nysCqRenewalDeadline("LD", "2027-01-31"), "2026-12-02");

// Status on each boundary, TD expiring 2027-03-01 (deadline 2027-01-15; the notice opens 90 days before it, 2026-10-17).
const S = (today: string) => nysCqStatus("TD", "2027-03-01", today);
eq("2a. 91 days before the deadline (2026-10-16): Current", S("2026-10-16"), "current");
eq("2b. 90 days before the deadline (2026-10-17): Renewal due", S("2026-10-17"), "renewal_due");
eq("2c. on the deadline (2027-01-15): Renewal due", S("2027-01-15"), "renewal_due");
eq("2d. the day after the deadline (2027-01-16): Renewal deadline passed", S("2027-01-16"), "renewal_deadline_passed");
eq("2e. on the expiration date (2027-03-01): Renewal deadline passed (good through that day)", S("2027-03-01"), "renewal_deadline_passed");
eq("2f. the day after expiration (2027-03-02): Expired", S("2027-03-02"), "expired");
eq("2g. LD on 2026-12-17 expiring 2027-03-01 (deadline 2026-12-31, 14 days off): Renewal due", nysCqStatus("LD", "2027-03-01", "2026-12-17"), "renewal_due");
eq("2h. across a year end: the day after an LD deadline of 2026-12-31 is 2027-01-01, Renewal deadline passed", nysCqStatus("LD", "2027-03-01", "2027-01-01"), "renewal_deadline_passed");

// 58-6.2(e): "until January 1, 2027".
eq("3a. the transition is open on 2026-12-31", nysLdTransitionOpen("2026-12-31"), true);
eq("3b. the transition is over on 2027-01-01", nysLdTransitionOpen("2027-01-01"), false);
eq("3c. a bad day never reads open", nysLdTransitionOpen("12/31/2026"), false);

// The category list of 58-6.4(f).
eq("4a. 26 categories, numbered 1 to 26 in order", NYS_PERMIT_CATEGORIES.map((c) => c.key), Array.from({ length: 26 }, (_, i) => String(i + 1)));
eq("4b. no em dash in any category name", NYS_PERMIT_CATEGORIES.filter((c) => c.name.includes("—")).length, 0);
eq("4c. a few names as the regulation prints them", [NYS_PERMIT_CATEGORIES[5].name, NYS_PERMIT_CATEGORIES[14].name, NYS_PERMIT_CATEGORIES[24].name],
  ["Blood pH and Gases, Clinical Chemistry, Endocrinology, or Fetal Defect Markers", "Hematology", "Transfusion Services"]);

// What a certificate must carry.
const code = (b: any) => { const c = cleanNysCq(b); return c.ok ? "ok" : c.code; };
eq("5a. a full technical director certificate is accepted", code({ staff_employee_id: 3, cq_type: "TD", expiration_date: "2028-06-30", issued_date: "2026-07-01", categories: ["15"] }), "ok");
eq("5b. no expiration date", code({ staff_employee_id: 3, cq_type: "LD" }), "EXPIRATION_REQUIRED");
eq("5c. February 30th isn't a date", code({ staff_employee_id: 3, cq_type: "LD", expiration_date: "2027-02-30" }), "EXPIRATION_REQUIRED");
eq("5d. issued the day it expires", code({ staff_employee_id: 3, cq_type: "LD", issued_date: "2027-01-01", expiration_date: "2027-01-01" }), "BAD_DATES");
eq("5e. TD with no category", code({ staff_employee_id: 3, cq_type: "TD", expiration_date: "2028-01-01", categories: [] }), "CATEGORY_REQUIRED");
eq("5f. LD with a category", code({ staff_employee_id: 3, cq_type: "LD", expiration_date: "2028-01-01", categories: ["1"] }), "LD_NO_CATEGORIES");
eq("5g. category 27", code({ staff_employee_id: 3, cq_type: "TD", expiration_date: "2028-01-01", categories: ["27"] }), "BAD_CATEGORY");
eq("5h. no person", code({ cq_type: "LD", expiration_date: "2028-01-01" }), "EMPLOYEE_REQUIRED");
eq("5i. an unknown type", code({ staff_employee_id: 3, cq_type: "AD", expiration_date: "2028-01-01" }), "BAD_CQ_TYPE");
const cleaned = cleanNysCq({ staff_employee_id: "3", cq_type: "TD", expiration_date: "2028-01-01", categories: ["15", "6", 15], certificate_number: "  A-1  ", notes: "" });
eq("5j. categories put in the regulation's order without repeats; text trimmed; empty notes stored as none", cleaned.ok ? [cleaned.value.categories, cleaned.value.certificate_number, cleaned.value.notes, cleaned.value.staff_employee_id] : cleaned, [["6", "15"], "A-1", null, 3]);
eq("5k. permit categories: order and repeats", cleanPermitCategories(["25", "6", "6"]), ["6", "25"]);
eq("5l. permit categories: an unknown key refuses the list", cleanPermitCategories(["6", "x"]), null);
eq("5m. permit categories: not a list", cleanPermitCategories("6"), null);

// Coverage on 2026-12-17.
const cov = nysCqCoverage(["6", "20"], [
  { staff_employee_id: 1, cq_type: "TD", expiration_date: "2026-12-16", categories: ["20"] },
  { staff_employee_id: 2, cq_type: "TD", expiration_date: "2026-12-17", categories: ["6", "20"] },
  { staff_employee_id: 3, cq_type: "LD", expiration_date: "2028-01-01", categories: [] },
], "2026-12-17");
eq("6a. expired yesterday covers nothing; expiring today still covers; a laboratory director certificate covers no category",
  cov.map((c) => [c.key, c.holders.map((h) => [h.staff_employee_id, h.status])]), [["6", [[2, "renewal_deadline_passed"]]], ["20", [[2, "renewal_deadline_passed"]]]]);

// Day arithmetic.
eq("7a. addDays across a leap day", addDays("2028-02-28", 1), "2028-02-29");
eq("7b. addDays backwards across a year", addDays("2027-01-01", -1), "2026-12-31");
eq("7c. isIsoDay refuses 2027-13-01", isIsoDay("2027-13-01"), false);

console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);
