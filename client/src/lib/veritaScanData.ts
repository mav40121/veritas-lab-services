// VeritaScan® — 173-item compliance checklist
// Domains: 10 compliance domains covering CLIA, TJC, CAP, AABB, COLA
// Each item: id, domain, question, TJC standard, CAP requirement, CFR citation,
// AABB standard (Blood Bank primary, "N/A" elsewhere), COLA criterion.
// Phase 3.5 (2026-05-01): aabb + cola added per A5 (ID-only references).
// 2026-12-03: every `cola` was checked item by item against the COLA criteria (blank where none applies) and is written by
// scripts/apply-veritascan-cola-refs.py from the owner-reviewed workbook; change them there. Every `aabb` was checked the
// same way against AABB's standards (blank where none applies, the confidence is low, or the standard changed before the
// final edition) and is written by scripts/apply-veritascan-aabb-refs.py; change them there.
// NYS PR 1 (2026-12-17): `clep` holds the Wadsworth CLEP standard ID(s) an item corresponds to, shown only to a NYS-CLEP
// laboratory and labeled pending review until Michael signs the set off (shared/clepRefs.ts). It is written by
// scripts/apply-veritascan-clep-refs.py from the owner-reviewed workbook and is absent on an item until then.

export type ScanStatus = "Compliant" | "Needs Attention" | "Immediate Action" | "N/A" | "Not Assessed";

export interface ScanItem {
  id: number;
  domain: ScanDomain;
  question: string;
  tjc: string;
  cap: string;
  cfr: string;
  aabb: string;
  cola: string;
  /** Wadsworth CLEP standard ID(s), for NYS-CLEP laboratories only; absent until the reviewed mapping is applied. */
  clep?: string;
}

export type ScanDomain =
  | "Quality Systems & QC"
  | "Calibration & Verification"
  | "Proficiency Testing"
  | "Personnel & Competency"
  | "Test Management & Procedures"
  | "Equipment & Maintenance"
  | "Safety & Environment"
  | "Blood Bank & Transfusion"
  | "Point of Care Testing"
  | "Leadership & Governance";

export const DOMAINS: ScanDomain[] = [
  "Quality Systems & QC",
  "Calibration & Verification",
  "Proficiency Testing",
  "Personnel & Competency",
  "Test Management & Procedures",
  "Equipment & Maintenance",
  "Safety & Environment",
  "Blood Bank & Transfusion",
  "Point of Care Testing",
  "Leadership & Governance",
];

export const SCAN_ITEMS: ScanItem[] = [
  // ─── QUALITY SYSTEMS & QC (20 items) ─────────────────────────────────────
  { id: 1, domain: "Quality Systems & QC", question: "Written QC policy documented, approved by laboratory director or designee, and current within 2 years?", tjc: "QSA.02.01.01 EP1", cap: "GEN.30000", cfr: "42 CFR §493.1256", aabb: "5.1.2, 1.3.1, 6.1.5", cola: "QC 1-2, ORG 15" },
  { id: 2, domain: "Quality Systems & QC", question: "QC performed at required frequency for all analytes and documented in the LIS or QC records?", tjc: "QSA.02.01.01 EP2", cap: "GEN.30000", cfr: "42 CFR §493.1256(d)", aabb: "5.1.2, 5.14.6", cola: "QC 15, QC 17, QC 2", clep: "QC S1, QC S9, QC S13" },
  { id: 3, domain: "Quality Systems & QC", question: "Levey-Jennings charts (or equivalent) maintained and reviewed by qualified personnel?", tjc: "QSA.02.07.01 EP1", cap: "GEN.30000", cfr: "42 CFR §493.1256(d)(10)", aabb: "", cola: "QC 16, QC 28, QC 25", clep: "QC S14, QC S13, HR S4" },
  { id: 4, domain: "Quality Systems & QC", question: "Corrective action documented whenever QC results fall outside acceptable ranges?", tjc: "QSA.02.12.01 EP1", cap: "GEN.20318", cfr: "42 CFR §493.1282(b)(2)", aabb: "5.1.2.2-5.1.2.3, 9.1", cola: "QC 26, QC 6", clep: "ICA S3, ICA S4, HR S5" },
  { id: 5, domain: "Quality Systems & QC", question: "QC acceptability ranges established for each analyte before patient testing resumes?", tjc: "QSA.02.07.01 EP2", cap: "CHM.14000", cfr: "42 CFR §493.1256(d)(10)", aabb: "5.1.2.1", cola: "QC 5, QC 8-9", clep: "QC S5, QC S6, QC S9" },
  { id: 6, domain: "Quality Systems & QC", question: "Medical director or designee reviews QC records at defined intervals and signs off?", tjc: "QSA.02.01.01 EP6", cap: "CHM.14916", cfr: "42 CFR §493.1445(e)(5) / §493.1407(e)(5)", aabb: "5.1.2.1, 6.2.10, 1.1.1", cola: "QC 28, LDR 5" },
  { id: 7, domain: "Quality Systems & QC", question: "New QC lot numbers verified before being placed in service?", tjc: "QSA.02.13.01 EP1", cap: "CHM.14000", cfr: "42 CFR §493.1256(d)(10)(i)", aabb: "4.3, 5.1.6", cola: "QC 8-9", clep: "QC S5, QC S6" },
  { id: 8, domain: "Quality Systems & QC", question: "Westgard or equivalent multi-rule system applied and documented for quantitative analytes?", tjc: "QSA.02.07.01 EP3", cap: "GEN.30000", cfr: "42 CFR §493.1256(d)", aabb: "", cola: "QC 5, QC 16, QC 25" },
  { id: 9, domain: "Quality Systems & QC", question: "QC failures result in patient result review and corrective action documentation before reporting?", tjc: "QSA.02.11.01 EP1", cap: "GEN.20318", cfr: "42 CFR §493.1282(b)(2)", aabb: "5.1.2.2-5.1.2.3", cola: "QC 26-27", clep: "RR S3, ICA S2, HR S4" },
  { id: 10, domain: "Quality Systems & QC", question: "End-of-month QC review performed and documented by department supervisor or director?", tjc: "QSA.02.12.01 EP2", cap: "CHM.14916", cfr: "42 CFR §493.1445(e)(5) / §493.1407(e)(5)", aabb: "5.1.2.1, 6.2.10", cola: "QC 28, LDR 5" },
  { id: 11, domain: "Quality Systems & QC", question: "Performance improvement (PI) program in place with documented objectives and outcomes?", tjc: "LD.03.07.01 EP1", cap: "GEN.20316", cfr: "42 CFR §493.1239, §493.1249, §493.1289, §493.1299", aabb: "9.3, 8.4", cola: "QA 1-2, QA 21", clep: "QMS S1, QMS S3, QMS S7" },
  { id: 12, domain: "Quality Systems & QC", question: "Critical values policy documented with defined analyte list, limits, and communication requirements?", tjc: "IM.04.01.01 EP1", cap: "COM.30000", cfr: "42 CFR §493.1291(g)", aabb: "", cola: "APM 15, APM 18, PST 20", clep: "REP S6, TPC S1, TR S4" },
  { id: 13, domain: "Quality Systems & QC", question: "Critical value communication documented with read-back, time, and recipient identity for each occurrence?", tjc: "IM.04.01.01 EP1", cap: "COM.30100", cfr: "42 CFR §493.1291(g)", aabb: "", cola: "PST 20, APM 18" },
  { id: 14, domain: "Quality Systems & QC", question: "Delta check policy in place and applied to applicable analytes?", tjc: "QSA.02.11.01 EP2", cap: "COM.04050", cfr: "42 CFR §493.1281(b)", aabb: "5.14.9.1, 5.14.9", cola: "QA 14" },
  { id: 15, domain: "Quality Systems & QC", question: "Reference ranges established, verified, or approved by medical director or designee for all reported analytes?", tjc: "QSA.02.01.01 EP4", cap: "COM.40605", cfr: "42 CFR §493.1253(b)(1)(ii)", aabb: "", cola: "VER 4, VER 13, VER 15", clep: "TPS S1, TPS S2, TPS S3" },
  { id: 16, domain: "Quality Systems & QC", question: "Specimen rejection criteria documented and staff trained on application?", tjc: "QSA.02.01.01 EP3", cap: "COM.06300", cfr: "42 CFR §493.1242(a)(7)", aabb: "5.11.2.3-5.11.2.4", cola: "APM 4, PRE 12", clep: "SP S4, DC S2, HR S9" },
  { id: 17, domain: "Quality Systems & QC", question: "Amended report policy in place with documentation of amendments and notification to ordering provider?", tjc: "IM.04.01.01 EP1", cap: "GEN.41310", cfr: "42 CFR §493.1291(k)", aabb: "6.2.5, 6.2.5.1, 7.2.4.2", cola: "PST 1-3", clep: "REP S4, QMS S3" },
  { id: 18, domain: "Quality Systems & QC", question: "Laboratory quality assessment plan reviewed and updated at least annually?", tjc: "LD.03.07.01 EP1", cap: "GEN.20326", cfr: "42 CFR §493.1239, §493.1249, §493.1289, §493.1299", aabb: "1.2.2", cola: "QA 1-2" },
  { id: 19, domain: "Quality Systems & QC", question: "Turnaround time (TAT) monitored with defined goals and documented corrective action for failures?", tjc: "LD.03.07.01 EP2", cap: "GEN.41345", cfr: "42 CFR §493.1291(a), (h)", aabb: "", cola: "QA 16, PST 7", clep: "QMS S3, QMS S4, REP S5" },
  { id: 20, domain: "Quality Systems & QC", question: "Proficiency testing failures trigger root cause analysis and corrective action documentation?", tjc: "QSA.02.12.01 EP3", cap: "COM.01700", cfr: "42 CFR §493.1236(a), §493.1445(e)(4)(iv) / §493.1407(e)(4)(iv)", aabb: "5.1.10, 9.1", cola: "PT 9, QA 13, PT 17", clep: "PT S11, PT S12, PT S13" },

  // ─── CALIBRATION & VERIFICATION (18 items) ────────────────────────────────
  { id: 21, domain: "Calibration & Verification", question: "Calibration verification performed at least every 6 months for all nonwaived tests requiring verification?", tjc: "QSA.02.03.01 EP3", cap: "CHM.13400, HEM.37365, IMM.33670", cfr: "42 CFR §493.1255", aabb: "3.5.1", cola: "CA 2-3, CA 6", clep: "CAL S2" },
  { id: 22, domain: "Calibration & Verification", question: "Calibration verification records include assigned values, observed values, % recovery, and pass/fail determination?", tjc: "QSA.02.03.01 EP5", cap: "CHM.13400, HEM.37365, IMM.33670", cfr: "42 CFR §493.1255(b)", aabb: "", cola: "CA 9, CA 2" },
  { id: 23, domain: "Calibration & Verification", question: "Calibration verification uses a minimum of 3 levels spanning the reportable range (low, mid, high)?", tjc: "QSA.02.03.01 EP2", cap: "CHM.13600, HEM.37375, IMM.33818", cfr: "42 CFR §493.1255(b)(2)(ii)", aabb: "", cola: "CA 2", clep: "CAL S2" },
  { id: 24, domain: "Calibration & Verification", question: "Acceptability criteria for calibration verification defined and documented (the manufacturer's criteria, or a limit the medical director or designee adopts with the reason documented)?", tjc: "QSA.02.03.01 EP1", cap: "CHM.13400, HEM.37365, IMM.33670", cfr: "42 CFR §493.1255(b)(2)(i)", aabb: "3.5.1.1", cola: "CA 2, APM 7", clep: "CAL S2, TPC S1" },
  { id: 25, domain: "Calibration & Verification", question: "Failed calibration verification triggers corrective action and patient result review before reporting resumes?", tjc: "QSA.02.02.01 EP6", cap: "CHM.13500, HEM.37370, IMM.33744", cfr: "42 CFR §493.1255(a)(3), §493.1282(b)(2)", aabb: "3.5.2, 3.5.4", cola: "CA 6-7, QC 27", clep: "ICA S3, RR S3, TPC S1" },
  { id: 26, domain: "Calibration & Verification", question: "Method comparison (correlation) performed before any new method or instrument placed into service?", tjc: "QSA.02.01.01 EP3", cap: "COM.40300", cfr: "42 CFR §493.1253(b)(1)(i)(A)", aabb: "5.1.1.1, 5.1.4, 3.2.3", cola: "VER 1, VER 5, VER 15" },
  { id: 27, domain: "Calibration & Verification", question: "Method comparison uses a director-defined number of patient samples spanning the reportable range?", tjc: "QSA.02.01.01 EP3", cap: "COM.40300", cfr: "42 CFR §493.1253(b)(1)(i)(A)", aabb: "", cola: "VER 1, VER 15" },
  { id: 28, domain: "Calibration & Verification", question: "Method comparison acceptability criteria defined and applied (Pearson r, slope, bias vs. the laboratory's adopted criterion)?", tjc: "QSA.02.08.01 EP3", cap: "COM.04300", cfr: "42 CFR §493.1253(b)(1)(i)(A)", aabb: "5.1.4.1", cola: "VER 1, VER 15" },
  { id: 29, domain: "Calibration & Verification", question: "Correlation studies performed when multiple instruments perform the same test and documented on file?", tjc: "QSA.02.08.01 EP1, EP2", cap: "COM.04250", cfr: "42 CFR §493.1281(a)", aabb: "5.1.2.4", cola: "QA 12", clep: "TPS S5" },
  { id: 30, domain: "Calibration & Verification", question: "Precision verification (EP15 or equivalent) performed before any new method placed into service?", tjc: "QSA.02.01.01 EP5", cap: "COM.40300", cfr: "42 CFR §493.1253(b)(1)(i)(B)", aabb: "5.1.1.1", cola: "VER 2, VER 6", clep: "TPS S1, TPS S2, TPS S4" },
  { id: 31, domain: "Calibration & Verification", question: "Reportable range verified and documented for each test system?", tjc: "QSA.02.01.01 EP1", cap: "COM.40300", cfr: "42 CFR §493.1253(b)(1)(i)(C)", aabb: "", cola: "VER 3, VER 7, CA 2", clep: "TPS S1, TPC S1, TPS S3" },
  { id: 32, domain: "Calibration & Verification", question: "Accuracy verification (bias study) performed and documented for each new test method?", tjc: "QSA.02.01.01 EP1", cap: "COM.40300", cfr: "42 CFR §493.1253(b)(1)(i)(A)", aabb: "5.1.1.1", cola: "VER 1, VER 5", clep: "TPS S1, TPS S2, TPS S3" },
  { id: 33, domain: "Calibration & Verification", question: "Waived tests excluded from calibration verification requirement (not performing unnecessary studies)?", tjc: "N/A", cap: "N/A", cfr: "42 CFR §493.15", aabb: "", cola: "" },
  { id: 34, domain: "Calibration & Verification", question: "Calibration verification records retained for minimum 2 years (10 years for immunohematology)?", tjc: "DC.02.04.01 EP1", cap: "GEN.20377", cfr: "42 CFR §493.1105(a)(3)", aabb: "", cola: "CA 9, PST 27" },
  { id: 35, domain: "Calibration & Verification", question: "Calibration verification sign-off date (not data collection date) used to calculate next due date?", tjc: "QSA.02.03.01 EP2", cap: "CHM.13400, HEM.37365, IMM.33670", cfr: "42 CFR §493.1255", aabb: "", cola: "" },
  { id: 36, domain: "Calibration & Verification", question: "Instruments with factory-locked calibration documented as exempt from calibration verification?", tjc: "N/A", cap: "CHM.13400, HEM.37365, IMM.33670", cfr: "42 CFR §493.1255", aabb: "", cola: "CA 1-2" },
  { id: 37, domain: "Calibration & Verification", question: "Materials used for calibration verification have documented true values (calibrators, PT samples, or QC material)?", tjc: "QSA.02.03.01 EP3", cap: "CHM.13100, HEM.37363, IMM.33448", cfr: "42 CFR §493.1255(b)(2)(i)", aabb: "3.5.1, 3.5.1.2", cola: "CA 2, CA 9" },
  { id: 38, domain: "Calibration & Verification", question: "Calibration verification schedule maintained with next-due dates for all applicable instruments?", tjc: "QSA.02.03.01 EP3", cap: "CHM.13400, HEM.37365, IMM.33670", cfr: "42 CFR §493.1255", aabb: "3.5.1.1, 3.5.1", cola: "CA 2, VER 12" },

  // ─── PROFICIENCY TESTING (15 items) ───────────────────────────────────────
  { id: 39, domain: "Proficiency Testing", question: "Laboratory enrolled in approved PT program for all regulated analytes?", tjc: "QSA.01.01.01 EP1", cap: "COM.01300", cfr: "42 CFR §493.801", aabb: "5.1.10", cola: "PT 1, ORG 3", clep: "PT S1, PT FS" },
  { id: 40, domain: "Proficiency Testing", question: "PT samples handled identically to patient samples (same personnel, reagents, instrumentation)?", tjc: "QSA.01.03.01 EP1", cap: "COM.01600", cfr: "42 CFR §493.801(b)(1)", aabb: "", cola: "PT 5, PT 13", clep: "PT S4, HR S5" },
  { id: 41, domain: "Proficiency Testing", question: "PT results submitted on time for each testing event?", tjc: "QSA.01.01.01 EP2", cap: "COM.01300", cfr: "42 CFR §493.803", aabb: "5.1.10", cola: "LDR 4, PT 1" },
  { id: 42, domain: "Proficiency Testing", question: "PT results reviewed by laboratory director or designee and documented?", tjc: "QSA.01.02.01 EP1", cap: "COM.01700", cfr: "42 CFR §493.1236(a), §493.1445(e)(4)(iii) / §493.1407(e)(4)(iii)", aabb: "5.1.10", cola: "PT 8, PT 16, LDR 4", clep: "PT S10" },
  { id: 43, domain: "Proficiency Testing", question: "Unsuccessful PT performance triggers documented root cause analysis?", tjc: "QSA.02.12.01 EP4", cap: "COM.01700", cfr: "42 CFR §493.1236(a), §493.1445(e)(4)(iv) / §493.1407(e)(4)(iv)", aabb: "5.1.10, 9.1", cola: "PT 9, PT 11, QA 13", clep: "PT S11, PT S13" },
  { id: 44, domain: "Proficiency Testing", question: "PT records retained for minimum 2 years?", tjc: "DC.02.04.01 EP1", cap: "GEN.20377", cfr: "42 CFR §493.1105(a)(4)", aabb: "", cola: "PT 18", clep: "DSR S11, PT S16" },
  { id: 45, domain: "Proficiency Testing", question: "No communication with other laboratories about PT samples before deadline?", tjc: "QSA.01.04.01 EP1", cap: "COM.01800", cfr: "42 CFR §493.801(b)(4)", aabb: "5.1.10.1", cola: "PT 6", clep: "PT S6, PT S7, PT S8" },
  { id: 46, domain: "Proficiency Testing", question: "Alternative performance assessment (APA) in place for analytes without approved PT program?", tjc: "QSA.01.05.01 EP1", cap: "COM.01500", cfr: "42 CFR §493.1236(c)", aabb: "5.1.10.4", cola: "PT 3-4", clep: "PT S3, PT FS" },
  { id: 47, domain: "Proficiency Testing", question: "PT enrollment certificates current and on file for all PT programs?", tjc: "QSA.01.02.01 EP2", cap: "COM.01300", cfr: "42 CFR §493.801", aabb: "5.1.10", cola: "PT 1, ORG 3" },
  { id: 48, domain: "Proficiency Testing", question: "Corrective action documented for each individual unacceptable PT result, late submission, nonparticipation, or lack of consensus?", tjc: "QSA.02.12.01 EP5", cap: "COM.01700", cfr: "42 CFR §493.1236(b), (d), §493.1445(e)(4)(iv) / §493.1407(e)(4)(iv)", aabb: "5.1.10, 9.1", cola: "PT 9-10, PT 17" },
  { id: 49, domain: "Proficiency Testing", question: "Instrument comparison performed between all instruments running the same test, with PT on the primary method only?", tjc: "QSA.02.08.01 EP1", cap: "COM.04250", cfr: "42 CFR §493.1281(a)", aabb: "5.1.2.4", cola: "QA 12, PT 2", clep: "TPS S5, PT S1" },
  { id: 50, domain: "Proficiency Testing", question: "Personnel performing PT testing are the same staff who routinely perform patient testing?", tjc: "QSA.01.03.01 EP2", cap: "COM.01600", cfr: "42 CFR §493.801(b)(1)", aabb: "", cola: "PT 5, LDR 4", clep: "PT S4" },
  { id: 51, domain: "Proficiency Testing", question: "Trend analysis performed on PT scores over time to identify declining performance?", tjc: "QSA.01.02.01 EP3", cap: "COM.01700", cfr: "42 CFR §493.1236(a)", aabb: "9.3, 5.1.10", cola: "PT 8-9" },
  { id: 52, domain: "Proficiency Testing", question: "PT samples tested in the same manner and time frame as patient samples (not held)?", tjc: "QSA.01.03.01 EP3", cap: "COM.01600", cfr: "42 CFR §493.801(b)(1)", aabb: "", cola: "PT 5, PT 13", clep: "PT S4, PT S5" },
  { id: 53, domain: "Proficiency Testing", question: "Laboratory has documented process for handling and storing PT materials prior to testing?", tjc: "QSA.01.03.01 EP4", cap: "COM.01600", cfr: "42 CFR §493.801", aabb: "", cola: "PT 13, PT 5" },

  // ─── PERSONNEL & COMPETENCY (20 items) ────────────────────────────────────
  { id: 54, domain: "Personnel & Competency", question: "Personnel files maintained for all laboratory staff with current licensure/certification on file?", tjc: "HR.01.02.03 EP1", cap: "GEN.54400", cfr: "42 CFR §493.1445(e)(12) / §493.1407(e)(11)", aabb: "2.1.5, 2.1.2", cola: "PER 2-3", clep: "HR S2, DSR S2" },
  { id: 55, domain: "Personnel & Competency", question: "Laboratory director meets CLIA qualification requirements for the complexity level performed?", tjc: "HR.01.02.03 EP1", cap: "DRA.10100", cfr: "42 CFR §493.1441", aabb: "2.1.2, 1.1.1", cola: "PER 2, ORG 3" },
  { id: 56, domain: "Personnel & Competency", question: "Technical supervisor qualifications meet CLIA requirements for high-complexity testing (if applicable)?", tjc: "HR.01.02.05 EP1", cap: "DRA.10200", cfr: "42 CFR §493.1449", aabb: "2.1.2", cola: "PER 2-3" },
  { id: 57, domain: "Personnel & Competency", question: "Testing personnel qualifications documented and meet CLIA requirements for complexity level performed?", tjc: "HR.01.02.07 EP1", cap: "GEN.54750", cfr: "42 CFR §493.1489", aabb: "2.1.2", cola: "PER 2-3", clep: "HR S2, HR S1, DR S4" },
  { id: 58, domain: "Personnel & Competency", question: "Initial competency assessment completed for all new testing personnel before unsupervised patient testing?", tjc: "HR.01.06.01 EP18", cap: "GEN.55500", cfr: "42 CFR §493.1445(e)(12) / §493.1407(e)(11)", aabb: "2.1.4", cola: "PER 7, PER 5, LDR 3", clep: "HR S6, HR S4, HR S8" },
  { id: 59, domain: "Personnel & Competency", question: "Annual competency assessment completed for all testing personnel?", tjc: "HR.01.06.01 EP19, EP20", cap: "GEN.55505", cfr: "42 CFR §493.1451(b)(9) / §493.1413(b)(9)", aabb: "2.1.4", cola: "PER 5, PER 5.8", clep: "HR S8, HR S9, HR S7" },
  { id: 60, domain: "Personnel & Competency", question: "Competency assessment includes all 6 required CLIA procedures (direct observation of test performance, monitoring recording and reporting, review of worksheets, QC, PT, and maintenance records, direct observation of maintenance and function checks, assessment of test performance, and problem-solving)?", tjc: "HR.01.06.01 EP18", cap: "GEN.55500", cfr: "42 CFR §493.1451(b)(8)(i)-(vi) / §493.1413(b)(8)(i)-(vi)", aabb: "2.1.4", cola: "PER 5.8, PER 5.1-5.6", clep: "HR S8" },
  { id: 61, domain: "Personnel & Competency", question: "Competency assessment records signed by laboratory director or designee?", tjc: "HR.01.06.01 EP3", cap: "GEN.55510", cfr: "42 CFR §493.1235", aabb: "2.1.4, 6.2.10", cola: "PER 5.8, PER 5" },
  { id: 62, domain: "Personnel & Competency", question: "Remedial training documented and re-assessment performed when competency deficiencies identified?", tjc: "HR.01.06.01 EP18", cap: "GEN.57000", cfr: "42 CFR §493.1445(e)(13) / §493.1407(e)(12)", aabb: "2.1.4.1", cola: "LDR 3, PER 5, PT 11" },
  { id: 63, domain: "Personnel & Competency", question: "Personnel performing testing on infrequently performed tests have documented concurrent QC requirement?", tjc: "HR.01.06.01 EP6", cap: "N/A", cfr: "42 CFR §493.1235", aabb: "", cola: "" },
  { id: 64, domain: "Personnel & Competency", question: "Laboratory director attestation on file confirming review of staff qualifications?", tjc: "LD.04.05.01 EP1", cap: "DRA.11300", cfr: "42 CFR §493.1445(e)(12) / §493.1407(e)(11)", aabb: "", cola: "LDR 3, PER 3" },
  { id: 65, domain: "Personnel & Competency", question: "Job descriptions current and signed for all laboratory positions?", tjc: "HR.01.02.07 EP2", cap: "N/A", cfr: "42 CFR §493.1445(e)(15) / §493.1407(e)(14)", aabb: "2.1.1", cola: "PER 1", clep: "HR S1, DR S4" },
  { id: 66, domain: "Personnel & Competency", question: "Training records maintained for all laboratory safety and regulatory training?", tjc: "HR.01.04.01 EP1", cap: "GEN.55450", cfr: "42 CFR §493.1445(e)(12) / §493.1407(e)(11)", aabb: "2.1.3, 2.1.5", cola: "PER 7, FAC 14, ORG 10", clep: "LS S2, HR S6, CON S1" },
  { id: 67, domain: "Personnel & Competency", question: "Delegation of authority documented when director is unavailable?", tjc: "LD.04.05.01 EP2", cap: "DRA.11425", cfr: "42 CFR §493.1445(a)-(b) / §493.1407(a)-(b)", aabb: "1.1.1", cola: "LDR 7", clep: "DR S4, DR FS, DR S3" },
  { id: 68, domain: "Personnel & Competency", question: "Personnel demonstrate knowledge of QC rules applicable to their assigned instruments?", tjc: "HR.01.06.01 EP18", cap: "GEN.55500", cfr: "42 CFR §493.1451(b)(8) / §493.1413(b)(8)", aabb: "2.1.4", cola: "PER 5.3, PER 5.6, PER 5" },
  { id: 69, domain: "Personnel & Competency", question: "Staff training documented for any new test, instrument, or procedure before patient testing?", tjc: "HR.01.04.01 EP2", cap: "GEN.55450", cfr: "42 CFR §493.1445(e)(12) / §493.1407(e)(11)", aabb: "2.1.3, 5.1.1.1, 5.1.5", cola: "PER 7", clep: "HR S6, HR S8, DC S2" },
  { id: 70, domain: "Personnel & Competency", question: "Current staff roster maintained with testing privileges documented?", tjc: "HR.01.02.07 EP3", cap: "GEN.54400", cfr: "42 CFR §493.1445(e)(15) / §493.1407(e)(14)", aabb: "2.1.5.1, 6.3.1.1", cola: "LDR 3, PER 1" },
  { id: 71, domain: "Personnel & Competency", question: "State licensure requirements for laboratory personnel verified and current (if applicable)?", tjc: "HR.01.02.05 EP1", cap: "GEN.54400", cfr: "42 CFR §493.1489(a) / §493.1423(a)", aabb: "2.1.2", cola: "PER 2-3, ORG 1", clep: "HR S2, DR S4" },
  { id: 72, domain: "Personnel & Competency", question: "Continuing education records maintained for applicable personnel?", tjc: "HR.01.05.03 EP1", cap: "GEN.54200", cfr: "42 CFR §493.1445(e)(13) / §493.1407(e)(12)", aabb: "2.1.6", cola: "PER 6", clep: "HR S10, DSR S2" },
  { id: 73, domain: "Personnel & Competency", question: "Laboratory director on site at least every 6 months (at least 4 months apart) with visits documented, and accessible for telephone or electronic consultation as needed?", tjc: "LD.04.05.01 EP3", cap: "DRA.10432", cfr: "42 CFR §493.1445(c) / §493.1407(c)", aabb: "", cola: "LDR 1.1, LDR 1" },

  // ─── TEST MANAGEMENT & PROCEDURES (18 items) ──────────────────────────────
  { id: 74, domain: "Test Management & Procedures", question: "Written SOPs exist for every test performed, including pre-analytic, analytic, and post-analytic steps?", tjc: "DC.02.01.01 EP1", cap: "COM.10000", cfr: "42 CFR §493.1251", aabb: "1.3, 6.1", cola: "ORG 11-12, APM 10", clep: "TPC S1, AS FS, DC S1" },
  { id: 75, domain: "Test Management & Procedures", question: "SOPs reviewed, approved, and signed by laboratory director or designee at least every 2 years?", tjc: "DC.02.01.01 EP2", cap: "COM.10100", cfr: "42 CFR §493.1251(d)", aabb: "6.1.5, 1.3.1, 6.1.2", cola: "ORG 15-17", clep: "DC S5, DC S4" },
  { id: 76, domain: "Test Management & Procedures", question: "SOPs accessible to all testing personnel at point of use?", tjc: "DC.02.01.01 EP3", cap: "COM.10000", cfr: "42 CFR §493.1251(a)", aabb: "6.1.2, 6.1.9", cola: "ORG 13", clep: "DC S1, DR S4" },
  { id: 77, domain: "Test Management & Procedures", question: "Discontinued SOPs retained for minimum 2 years after the date of discontinuance?", tjc: "DC.02.04.01 EP2", cap: "COM.10500", cfr: "42 CFR §493.1105(a)(2)", aabb: "", cola: "ORG 19-20", clep: "DSR S3, DC S6" },
  { id: 78, domain: "Test Management & Procedures", question: "CLIA test complexity certificates match the complexity level of all tests being performed?", tjc: "LD.04.01.01 EP1", cap: "GEN.20361", cfr: "42 CFR Part 493 Subparts B through D", aabb: "", cola: "ORG 1-2" },
  { id: 79, domain: "Test Management & Procedures", question: "Test requisition system captures required elements (patient ID, ordering provider, test ordered, date/time)?", tjc: "IM.04.01.01 EP1", cap: "GEN.40750", cfr: "42 CFR §493.1241(c)", aabb: "5.11.1, 5.11.1.1", cola: "PRE 4-6", clep: "TR S3, TR S1, TR S2" },
  { id: 80, domain: "Test Management & Procedures", question: "Laboratory reports include required elements (patient ID, test name, result, units, reference range, interpretation if applicable)?", tjc: "IM.04.01.01 EP1", cap: "GEN.41096", cfr: "42 CFR §493.1291(c)", aabb: "", cola: "PST 9-16", clep: "REP S2" },
  { id: 81, domain: "Test Management & Procedures", question: "Patient test reports retained for at least 2 years (10 years for pathology reports, per 21 CFR 606.160(d) for immunohematology), and cytology slides for at least 5 years?", tjc: "DC.02.04.01 EP3", cap: "GEN.20377", cfr: "42 CFR §493.1105(a)(6), (a)(7)", aabb: "", cola: "PST 24, PST 26, CYT 118", clep: "DSR S9, DSR S10" },
  { id: 82, domain: "Test Management & Procedures", question: "Specimen labeling policy documented with minimum required identifiers?", tjc: "IM.04.01.01 EP1", cap: "GEN.40491", cfr: "42 CFR §493.1242(a)(3)", aabb: "5.11.2, 5.11.2.1, 5.11.2.4", cola: "PRE 17, PRE 12", clep: "SP S1, PRS FS, SP S4" },
  { id: 83, domain: "Test Management & Procedures", question: "Specimen collection procedures documented with required pre-analytic instructions for each test type?", tjc: "DC.02.01.01 EP4", cap: "COM.06000", cfr: "42 CFR §493.1242(a)(1)-(2)", aabb: "5.11, 5.11.2.2, 1.3", cola: "APM 2, PRE 11-12", clep: "SP S1, TPC S1" },
  { id: 84, domain: "Test Management & Procedures", question: "Panic value notification documented with required read-back confirmation for each occurrence?", tjc: "IM.04.01.01 EP1", cap: "COM.30000", cfr: "42 CFR §493.1291(g)", aabb: "", cola: "PST 20, APM 15" },
  { id: 85, domain: "Test Management & Procedures", question: "LDTs (laboratory developed tests) validated per CLIA requirements with full validation documentation on file?", tjc: "QSA.02.01.01 EP2", cap: "COM.40350", cfr: "42 CFR §493.1253(b)(2)", aabb: "5.1.1.1, 5.1.4, 5.1.4.1", cola: "VER 5, VER 16-17", clep: "TPS S2, TPS S3, DSR S8" },
  { id: 86, domain: "Test Management & Procedures", question: "Package inserts current and accessible for all kit-based tests?", tjc: "DC.02.01.01 EP5", cap: "COM.40250", cfr: "42 CFR §493.1251", aabb: "5.1.6, 3.3, 6.1.9", cola: "QC 10, ORG 13" },
  { id: 87, domain: "Test Management & Procedures", question: "Reflex testing criteria and authorization documented in policy?", tjc: "DC.02.01.01 EP6", cap: "N/A", cfr: "N/A", aabb: "", cola: "" },
  { id: 88, domain: "Test Management & Procedures", question: "STAT vs. routine TAT goals defined for all test types and monitored?", tjc: "LD.03.07.01 EP1", cap: "GEN.41345", cfr: "42 CFR §493.1291(a), (h)", aabb: "", cola: "QA 16, PST 7" },
  { id: 89, domain: "Test Management & Procedures", question: "Reportable range (AMR) documented and verified for all quantitative tests?", tjc: "QSA.02.01.01 EP1", cap: "COM.40300, CHM.13600", cfr: "42 CFR §493.1253(b)(1)(i)(C)", aabb: "", cola: "VER 3, APM 15, VER 7", clep: "TPS S1, TPC S1, CAL S2" },
  { id: 90, domain: "Test Management & Procedures", question: "Biotin interference policy in place for immunoassay testing with patient notification procedure?", tjc: "DC.02.01.01 EP7", cap: "COM.40500", cfr: "42 CFR §493.1291(e)", aabb: "", cola: "APM 16, ORG 5" },
  { id: 91, domain: "Test Management & Procedures", question: "Interface verification documented between LIS and instruments to confirm result transmission accuracy?", tjc: "QSA.02.01.01 EP7", cap: "GEN.48500", cfr: "42 CFR §493.1291(a)", aabb: "", cola: "LIS 6, QA 17.1, LIS 2.5", clep: "LIS S1, LIS S4, LIS S2" },

  // ─── EQUIPMENT & MAINTENANCE (15 items) ───────────────────────────────────
  { id: 92, domain: "Equipment & Maintenance", question: "Preventive maintenance performed per manufacturer's schedule for all instruments?", tjc: "EC.02.04.03 EP1", cap: "COM.30600", cfr: "42 CFR §493.1254", aabb: "3.5", cola: "MA 20-21, MA 17", clep: "LEI S6, LEI S5, GRM S3" },
  { id: 93, domain: "Equipment & Maintenance", question: "Maintenance records document completion date, performed by, and results for all scheduled maintenance?", tjc: "EC.02.04.03 EP1", cap: "COM.30675", cfr: "42 CFR §493.1254(a)", aabb: "3.5, 3.5.3, 6.2.6", cola: "MA 24-26", clep: "LEI S6, HR S5" },
  { id: 94, domain: "Equipment & Maintenance", question: "Temperature monitoring logs current for all temperature-sensitive storage (refrigerators, freezers, incubators)?", tjc: "EC.02.04.01 EP1", cap: "COM.30750", cfr: "42 CFR §493.1252(b)(2)", aabb: "3.8.2, 5.1.9.3, 5.1.9.3.1", cola: "MA 7-8, MA 10", clep: "FD S2, DSR S6, LEI S8" },
  { id: 95, domain: "Equipment & Maintenance", question: "Temperature excursion corrective action documented with patient impact assessment?", tjc: "EC.02.04.01 EP2", cap: "COM.30800", cfr: "42 CFR §493.1252(b)(2)", aabb: "3.9.3, 3.5.4, 7.2", cola: "MA 16", clep: "ICA S3, ICA S2, ICA S4" },
  { id: 96, domain: "Equipment & Maintenance", question: "Instrument function checks performed at frequency specified in manufacturer documentation?", tjc: "EC.02.04.03 EP1", cap: "COM.30600", cfr: "42 CFR §493.1254(a)(2)", aabb: "3.5, 3.5.3", cola: "MA 17-19", clep: "LEI S3" },
  { id: 97, domain: "Equipment & Maintenance", question: "Equipment repair records maintained with documentation of verification testing after repair?", tjc: "EC.02.04.01 EP3", cap: "COM.30675", cfr: "42 CFR §493.1254", aabb: "3.2, 3.5.3-3.5.4", cola: "QC 14, CA 6, MA 19", clep: "LEI S7, LEI S6, LEI S3" },
  { id: 98, domain: "Equipment & Maintenance", question: "Water quality monitoring performed and documented for applicable instruments (deionized, distilled)?", tjc: "EC.02.04.03 EP1", cap: "GEN.41500", cfr: "42 CFR §493.1252(b)(1)", aabb: "", cola: "MA 5" },
  { id: 99, domain: "Equipment & Maintenance", question: "Reagent and supply lot numbers documented with acceptance testing records before use?", tjc: "QSA.02.13.01 EP1", cap: "COM.30450", cfr: "42 CFR §493.1256(e)(1)", aabb: "4.3, 5.1.8.2, 4.3.2", cola: "QC 14, CA 5", clep: "RGM S1, RGM S2, GRM S4" },
  { id: 100, domain: "Equipment & Maintenance", question: "Reagent storage conditions monitored and documented per manufacturer requirements?", tjc: "QSA.02.13.01 EP2", cap: "COM.30350", cfr: "42 CFR §493.1252(b)", aabb: "5.1.9.2, 5.1.6, 3.8.2", cola: "MA 2, MA 7, MA 16", clep: "FD S2, GRM S3, RGM S5" },
  { id: 101, domain: "Equipment & Maintenance", question: "Out-of-service instruments documented with patient result review and corrective action?", tjc: "EC.02.04.01 EP3", cap: "GEN.20318", cfr: "42 CFR §493.1254", aabb: "3.5.2-3.5.4", cola: "QA 10, APM 19, VER 14", clep: "LEI S7, ICA S2" },
  { id: 102, domain: "Equipment & Maintenance", question: "Pipette and volumetric equipment calibration documented at required intervals?", tjc: "EC.02.04.03 EP1", cap: "COM.30820", cfr: "42 CFR §493.1254", aabb: "3.5.1, 3.5.1.2", cola: "FAC 9, FAC 11", clep: "LEI S3, LEI S2" },
  { id: 103, domain: "Equipment & Maintenance", question: "Centrifuge speed and timer verified at required intervals?", tjc: "EC.02.04.03 EP1", cap: "GEN.41017", cfr: "42 CFR §493.1254", aabb: "3.5.1, 3.5.1.1", cola: "MA 22", clep: "LEI S3, IH S6" },
  { id: 104, domain: "Equipment & Maintenance", question: "Reagent expiration dates checked and documented before use?", tjc: "QSA.02.13.01 EP3", cap: "COM.30400", cfr: "42 CFR §493.1252(d)", aabb: "5.1.6, 4.3.2", cola: "MA 4, MA 1", clep: "GRM S6, RGM S1, RGM S3" },
  { id: 105, domain: "Equipment & Maintenance", question: "New reagent lot acceptance testing performed before patient use?", tjc: "QSA.02.13.01 EP4", cap: "COM.30450", cfr: "42 CFR §493.1255(b)(3)(i), §493.1256(e)(1)", aabb: "4.3, 5.1.2, 4.3.2.1", cola: "CA 5, QC 14", clep: "RGM S2, GRM S4, RGM S1" },
  { id: 106, domain: "Equipment & Maintenance", question: "Instrument downtime log maintained with escalation process for extended outages?", tjc: "EC.02.04.01 EP3", cap: "N/A", cfr: "42 CFR §493.1254", aabb: "3.5.3, 1.5, 3.6.1", cola: "APM 19, FAC 20" },

  // ─── SAFETY & ENVIRONMENT (15 items) ──────────────────────────────────────
  { id: 107, domain: "Safety & Environment", question: "Written exposure control plan for bloodborne pathogens current and accessible?", tjc: "EC.02.01.01 EP1", cap: "GEN.74000", cfr: "29 CFR §1910.1030", aabb: "10.2", cola: "FAC 14, FAC 14.1" },
  { id: 108, domain: "Safety & Environment", question: "Annual bloodborne pathogen training documented for all laboratory personnel?", tjc: "EC.02.01.01 EP2", cap: "GEN.74000", cfr: "29 CFR §1910.1030(g)(2)", aabb: "10.2, 2.1.3", cola: "FAC 14", clep: "LS S2, LS S8" },
  { id: 109, domain: "Safety & Environment", question: "Chemical hygiene plan (CHP) current and reviewed annually?", tjc: "EC.02.02.01 EP1", cap: "GEN.76000", cfr: "29 CFR §1910.1450", aabb: "10.2", cola: "FAC 14.1, HIS 12, CYT 17" },
  { id: 110, domain: "Safety & Environment", question: "Safety data sheets (SDS) accessible for all hazardous chemicals used in the laboratory?", tjc: "EC.02.02.01 EP2", cap: "GEN.76100", cfr: "29 CFR §1910.1200", aabb: "10.2", cola: "FAC 14.1, HIS 25, CYT 30" },
  { id: 111, domain: "Safety & Environment", question: "Personal protective equipment (PPE) available, used appropriately, and documented in training?", tjc: "EC.02.01.01 EP3", cap: "GEN.74100", cfr: "29 CFR §1910.132", aabb: "10.1-10.2", cola: "FAC 15-17", clep: "LS S10, LS S8, LS S2" },
  { id: 112, domain: "Safety & Environment", question: "Hepatitis B vaccination offered to all personnel with occupational exposure risk?", tjc: "EC.02.01.01 EP4", cap: "GEN.74700", cfr: "29 CFR §1910.1030(f)", aabb: "10.2", cola: "FAC 14" },
  { id: 113, domain: "Safety & Environment", question: "Fire safety equipment (extinguishers, alarms) functional and inspected per facility policy?", tjc: "EC.02.03.01 EP1", cap: "GEN.75700", cfr: "29 CFR §1910.157", aabb: "", cola: "FAC 5" },
  { id: 114, domain: "Safety & Environment", question: "Biological waste disposal procedures compliant with state and federal regulations?", tjc: "EC.02.01.01 EP5", cap: "GEN.77900", cfr: "29 CFR §1910.1030(d)(4)", aabb: "10.2-10.3", cola: "FAC 12-13", clep: "LS S17, LS S9" },
  { id: 115, domain: "Safety & Environment", question: "Emergency procedures documented for spill containment, exposure incidents, and evacuation?", tjc: "EM.02.02.01 EP1", cap: "GEN.73800", cfr: "29 CFR §1910.38", aabb: "1.6, 10.1", cola: "FAC 14.1, FAC 20, FAC 14" },
  { id: 116, domain: "Safety & Environment", question: "Exposure incident reports filed and post-exposure follow-up documented?", tjc: "EC.02.01.01 EP6", cap: "GEN.74800", cfr: "29 CFR §1910.1030(f)(3)", aabb: "10.2", cola: "FAC 14", clep: "LS S5, LS S3, LS S4" },
  { id: 117, domain: "Safety & Environment", question: "Laboratory ventilation adequate for chemical fume generation (fume hoods functional)?", tjc: "EC.02.02.01 EP3", cap: "GEN.76710", cfr: "29 CFR §1910.1450", aabb: "", cola: "FAC 1, HIS 16, CYT 21", clep: "LS S15, FD S1" },
  { id: 118, domain: "Safety & Environment", question: "Eyewash stations available, functional, and tested weekly per ANSI standards?", tjc: "EC.02.02.01 EP4", cap: "GEN.77400", cfr: "29 CFR §1910.151", aabb: "", cola: "FAC 14.1, HIS 10, CYT 14" },
  { id: 119, domain: "Safety & Environment", question: "Chemical storage segregated appropriately (flammables, acids, bases, oxidizers)?", tjc: "EC.02.02.01 EP5", cap: "GEN.76500", cfr: "29 CFR §1910.1200", aabb: "10.2", cola: "FAC 12, HIS 23" },
  { id: 120, domain: "Safety & Environment", question: "Radiation safety program in place if radioactive materials used (survey meter, dosimetry, disposal)?", tjc: "N/A", cap: "GEN.77110", cfr: "10 CFR Part 20", aabb: "10.2", cola: "FAC 12, RB 3" },
  { id: 121, domain: "Safety & Environment", question: "Annual safety inspection of laboratory areas documented with findings and corrective actions?", tjc: "EC.02.01.01 EP7", cap: "GEN.73400", cfr: "29 CFR §1910.22", aabb: "10.2, 8.1, 9.1", cola: "" },

  // ─── BLOOD BANK & TRANSFUSION (20 items) ──────────────────────────────────
  { id: 122, domain: "Blood Bank & Transfusion", question: "ABO and Rh typing performed on all blood products before transfusion?", tjc: "QSA.05.08.01 EP1", cap: "TRM.40450", cfr: "42 CFR §493.1271(a)", aabb: "", cola: "TS 41, IH 2, IH 4" },
  { id: 123, domain: "Blood Bank & Transfusion", question: "Compatibility testing (crossmatch or electronic crossmatch) performed per facility protocol?", tjc: "QSA.05.09.01 EP1", cap: "TRM.40650", cfr: "42 CFR §493.1271(a)", aabb: "5.16.1-5.16.2, 5.16.1.1", cola: "TS 44-46", clep: "IH S1, IH S4" },
  { id: 124, domain: "Blood Bank & Transfusion", question: "Antibody screen performed on all patients requiring blood transfusion?", tjc: "QSA.05.08.01 EP2", cap: "TRM.40600", cfr: "42 CFR §493.1271(a)", aabb: "5.14.3, 5.14", cola: "TS 39, TS 3.1, IH 10" },
  { id: 125, domain: "Blood Bank & Transfusion", question: "Blood product issuing procedure includes two-person verification or equivalent safety check?", tjc: "QSA.05.10.01 EP1", cap: "TRM.40950", cfr: "42 CFR §493.1103(c)(2)", aabb: "5.23, 5.25", cola: "TS 60-61, TS 67" },
  { id: 126, domain: "Blood Bank & Transfusion", question: "Transfusion reaction investigation policy documented with required workup steps?", tjc: "QSA.05.01.01 EP1", cap: "TRM.41650", cfr: "42 CFR §493.1271(e), §493.1103(d)", aabb: "7.3.5, 7.3.5.1-7.3.5.2", cola: "TS 72, TS 74-75", clep: "LBS S5, LBS S2" },
  { id: 127, domain: "Blood Bank & Transfusion", question: "Transfusion fatality reporting to FDA within required timeframes (immediate for suspected transfusion-related fatality)?", tjc: "QSA.05.22.01 EP1", cap: "TRM.30970", cfr: "21 CFR §606.170(b)", aabb: "7.4, 7.3.5.4", cola: "TS 84" },
  { id: 128, domain: "Blood Bank & Transfusion", question: "Blood product storage temperatures monitored continuously with alarms documented?", tjc: "QSA.05.04.01 EP1", cap: "TRM.42500", cfr: "42 CFR §493.1271(c)", aabb: "5.1.9.3.1, 3.9, 3.9.3", cola: "TS 9, TS 13, TS 15", clep: "IH S7, FD S2, DSR S6" },
  { id: 129, domain: "Blood Bank & Transfusion", question: "Blood product inventory management system in place with lot traceability?", tjc: "QSA.05.07.01 EP1", cap: "TRM.31375", cfr: "21 CFR §606.160", aabb: "5.1.8.2, 6.2.1.1, 5.1.8.5", cola: "TS 85, TS 4.1, TS 101" },
  { id: 130, domain: "Blood Bank & Transfusion", question: "Massive transfusion protocol (MTP) or equivalent in place and accessible?", tjc: "QSA.05.11.01 EP1", cap: "TRM.40770", cfr: "N/A", aabb: "5.19.6, 5.27, 5.27.2", cola: "TS 4.2, TS 48" },
  { id: 131, domain: "Blood Bank & Transfusion", question: "Blood bank records retained per AABB/FDA requirements (10 years for compatibility testing)?", tjc: "DC.02.04.01 EP4", cap: "TRM.32250", cfr: "21 CFR §606.160(d)", aabb: "", cola: "TS 103, PST 25, QC 30" },
  { id: 132, domain: "Blood Bank & Transfusion", question: "Emergency release protocol documented for uncrossmatched blood?", tjc: "QSA.05.11.01 EP1", cap: "TRM.40770", cfr: "42 CFR §493.1271(a)(1); 21 CFR §606.151(e)", aabb: "5.27, 5.27.1, 5.27.6", cola: "TS 48-50", clep: "LBS S2" },
  { id: 133, domain: "Blood Bank & Transfusion", question: "Blood product visual inspection performed before issue and documented?", tjc: "QSA.05.10.01 EP2", cap: "TRM.42450", cfr: "N/A", aabb: "5.22-5.23", cola: "TS 23, TS 91", clep: "LBS S2" },
  { id: 134, domain: "Blood Bank & Transfusion", question: "Irradiation and leukoreduction policies documented with appropriate indications?", tjc: "QSA.05.14.01 EP1", cap: "TRM.40720", cfr: "N/A", aabb: "5.19.1, 5.19.4, 5.19.4.2", cola: "TS 47" },
  { id: 135, domain: "Blood Bank & Transfusion", question: "Blood utilization review program in place with data reported to medical staff?", tjc: "LD.03.07.01 EP1", cap: "TRM.40875", cfr: "N/A", aabb: "8.5", cola: "" },
  { id: 136, domain: "Blood Bank & Transfusion", question: "Consent for transfusion policy in place with documentation in the patient medical record?", tjc: "QSA.05.01.01 EP2", cap: "TRM.40875", cfr: "N/A", aabb: "5.28.1, 5.28.1.1, 5.29.1", cola: "" },
  { id: 137, domain: "Blood Bank & Transfusion", question: "ISBT 128 or equivalent product labeling standard applied for traceability?", tjc: "QSA.05.07.01 EP2", cap: "TRM.43600", cfr: "21 CFR §606.121", aabb: "5.1.8.3.1, 5.1.8.5.2", cola: "" },
  { id: 138, domain: "Blood Bank & Transfusion", question: "Blood administration training documented for nursing staff including two-patient-identifier verification?", tjc: "QSA.05.10.01 EP3", cap: "TRM.41025", cfr: "N/A", aabb: "5.28.4, 5.28, 2.1.3", cola: "TS 104" },
  { id: 139, domain: "Blood Bank & Transfusion", question: "Special transfusion requirements (e.g., CMV negative, antigen negative) documented and verified before issue?", tjc: "QSA.05.09.01 EP2", cap: "TRM.40720", cfr: "42 CFR §493.1271(a)", aabb: "5.19, 5.23, 5.14.9", cola: "TS 47, TS 45, TS 42" },
  { id: 140, domain: "Blood Bank & Transfusion", question: "Donor records/deferrals accessible and integrated with blood product receipt from supplier?", tjc: "QSA.05.22.01 EP2", cap: "TRM.32300", cfr: "21 CFR §606.160", aabb: "", cola: "" },
  { id: 141, domain: "Blood Bank & Transfusion", question: "Blood bank QC program includes daily reagent QC (anti-sera, reagent red cells, check cells)?", tjc: "QSA.05.05.01 EP1", cap: "TRM.31400", cfr: "42 CFR §493.1256(e)(1)", aabb: "5.1.2, 5.14.6", cola: "IH 5, IH 9, IH 11.1" },

  // ─── POINT OF CARE TESTING (17 items) ─────────────────────────────────────
  { id: 142, domain: "Point of Care Testing", question: "POCT coordinator designated with documented oversight responsibilities?", tjc: "WT.02.01.01 EP1", cap: "POC.03550", cfr: "N/A", aabb: "", cola: "" },
  { id: 143, domain: "Point of Care Testing", question: "All POCT operators trained and competency assessed before performing patient testing?", tjc: "WT.03.01.01 EP1", cap: "POC.06875", cfr: "42 CFR §493.1235", aabb: "", cola: "WAV 6, PER 7, PER 5", clep: "HR S6, HR S8" },
  { id: 144, domain: "Point of Care Testing", question: "Annual POCT operator competency assessments current for all staff performing POC tests?", tjc: "WT.03.01.01 EP6", cap: "POC.06915", cfr: "42 CFR §493.1235", aabb: "", cola: "WAV 6, PER 5", clep: "HR S8" },
  { id: 145, domain: "Point of Care Testing", question: "POCT QC performed at required frequency and records accessible?", tjc: "WT.04.01.01 EP1", cap: "POC.07300", cfr: "42 CFR §493.1256", aabb: "", cola: "WAV 2, QC 15, QC 17", clep: "QC S1, QC S9, QC S13" },
  { id: 146, domain: "Point of Care Testing", question: "Failed POCT QC results trigger corrective action and device lockout or documentation of clinical necessity to continue?", tjc: "WT.04.01.01 EP2", cap: "POC.07484", cfr: "42 CFR §493.1282(b)(2)", aabb: "", cola: "WAV 3, QC 26-27" },
  { id: 147, domain: "Point of Care Testing", question: "POCT devices maintained per manufacturer requirements with logs accessible?", tjc: "EC.02.04.03 EP1", cap: "POC.03810", cfr: "42 CFR §493.1254", aabb: "", cola: "MA 20-21, WAV 1", clep: "LEI S6, LEI S5, GRM S3" },
  { id: 148, domain: "Point of Care Testing", question: "POCT reagent lot numbers and expiration dates documented with results?", tjc: "WT.05.01.01 EP1", cap: "COM.30400", cfr: "42 CFR §493.1252", aabb: "", cola: "" },
  { id: 149, domain: "Point of Care Testing", question: "POCT results interface or are manually entered into the EMR with appropriate reference ranges?", tjc: "IM.04.01.01 EP1", cap: "POC.04400", cfr: "42 CFR §493.1291", aabb: "", cola: "WAV 9, PST 16, LIS 5", clep: "LIS S1, LIS S4, REP S2" },
  { id: 150, domain: "Point of Care Testing", question: "POCT proficiency testing or APA enrolled and conducted for all regulated non-waived POC analytes?", tjc: "QSA.01.05.01 EP1", cap: "COM.01300", cfr: "42 CFR §493.801", aabb: "", cola: "PT 1, PT 3-4", clep: "PT S1, PT S3" },
  { id: 151, domain: "Point of Care Testing", question: "POCT written policies and procedures accessible at point of use?", tjc: "WT.01.01.01 EP1", cap: "COM.10000", cfr: "42 CFR §493.1251", aabb: "", cola: "WAV 7, ORG 13", clep: "DC S1, TPC S1" },
  { id: 152, domain: "Point of Care Testing", question: "POCT glucose meter correlation studies performed between all devices used for patient testing?", tjc: "WT.05.01.01 EP1", cap: "COM.04250", cfr: "42 CFR §493.1281(a)", aabb: "", cola: "QA 12", clep: "TPS S5" },
  { id: 153, domain: "Point of Care Testing", question: "POCT critical values policy consistent with core laboratory and nursing notification documented?", tjc: "IM.04.01.01 EP1", cap: "COM.30000", cfr: "42 CFR §493.1291(g)", aabb: "", cola: "APM 15, PST 20" },
  { id: 154, domain: "Point of Care Testing", question: "POCT device inventory current with CLIA certificate coverage verified for all devices?", tjc: "LD.04.01.01 EP1", cap: "GEN.20361", cfr: "42 CFR Part 493 Subparts B through D", aabb: "", cola: "ORG 1-3" },
  { id: 155, domain: "Point of Care Testing", question: "POCT program oversight committee or equivalent meets at defined intervals and minutes documented?", tjc: "LD.04.05.01 EP1", cap: "N/A", cfr: "42 CFR §493.1239", aabb: "", cola: "" },
  { id: 156, domain: "Point of Care Testing", question: "POCT operator lockout enforced for operators with lapsed competency or QC acknowledgment?", tjc: "WT.03.01.01 EP3", cap: "POC.06925", cfr: "42 CFR §493.1235", aabb: "", cola: "" },
  { id: 157, domain: "Point of Care Testing", question: "POCT blood glucose meters comply with FDA 2016 guidance for accuracy in intensive care patients (if applicable)?", tjc: "WT.04.01.01 EP3", cap: "N/A", cfr: "42 CFR §493.1253", aabb: "", cola: "VER 5, WAV 1" },
  { id: 158, domain: "Point of Care Testing", question: "POCT connectivity or middleware verified for accurate result transmission?", tjc: "IM.04.01.01 EP1", cap: "GEN.48500", cfr: "42 CFR §493.1291(a)", aabb: "", cola: "LIS 6, QA 17.1", clep: "LIS S1, LIS S2, LIS S5" },

  // ─── LEADERSHIP & GOVERNANCE (10 items) ───────────────────────────────────
  { id: 159, domain: "Leadership & Governance", question: "Laboratory director or designee reviews and signs off on all required policies at defined intervals?", tjc: "LD.04.05.01 EP1", cap: "COM.10100", cfr: "42 CFR §493.1251(d)", aabb: "1.3.1, 6.1.5", cola: "ORG 15-16, LDR 2", clep: "DC S5, LS S1, DC S4" },
  { id: 160, domain: "Leadership & Governance", question: "Laboratory reports to C-suite or hospital leadership with defined accountability structure?", tjc: "LD.04.01.01 EP3", cap: "GEN.54000", cfr: "42 CFR §493.1441", aabb: "1.1, 1.2.1", cola: "" },
  { id: 161, domain: "Leadership & Governance", question: "External agency recommendations (TJC, CAP, CMS) acted upon and responses documented?", tjc: "LD.04.01.01 EP4", cap: "GEN.26791", cfr: "42 CFR §493.1773", aabb: "8.2-8.3", cola: "", clep: "DR S4, QMS S7, QMS S6" },
  { id: 162, domain: "Leadership & Governance", question: "CLIA certificate current and posted in the laboratory?", tjc: "LD.04.01.01 EP1", cap: "GEN.20361", cfr: "42 CFR Part 493 Subparts B through D", aabb: "", cola: "ORG 1" },
  { id: 163, domain: "Leadership & Governance", question: "Accreditation body notification provided for all required reportable events (new testing, director change, ownership change)?", tjc: "LD.04.01.01 EP2", cap: "GEN.26791", cfr: "42 CFR §493.63", aabb: "", cola: "ORG 3" },
  { id: 164, domain: "Leadership & Governance", question: "Laboratory strategic plan or quality goals established and reviewed annually?", tjc: "LD.03.07.01 EP1", cap: "GEN.20316", cfr: "42 CFR §493.1239", aabb: "1.2.2, 1.2", cola: "", clep: "QMS S1, QMS S7, QMS FS" },
  { id: 165, domain: "Leadership & Governance", question: "Corrective action log maintained with documented resolution for all open items?", tjc: "QSA.02.12.01 EP1", cap: "GEN.20318", cfr: "42 CFR §493.1282", aabb: "9.1, 9.1.1", cola: "QA 3-4, QA 21", clep: "ICA S4, ICA S2, ICA S5" },
  { id: 166, domain: "Leadership & Governance", question: "Laboratory participates in hospital patient safety program and medical staff committees as required?", tjc: "LD.04.05.01 EP4", cap: "DRA.10435", cfr: "N/A", aabb: "", cola: "" },
  { id: 167, domain: "Leadership & Governance", question: "Disaster recovery and business continuity plan in place for laboratory operations?", tjc: "EM.02.02.01 EP1", cap: "GEN.73800", cfr: "N/A", aabb: "1.5-1.6, 3.6.1", cola: "FAC 20", clep: "GRM S1, RM FS, LIS S6" },
  { id: 168, domain: "Leadership & Governance", question: "Annual laboratory self-assessment or mock inspection performed and findings documented?", tjc: "LD.04.05.01 EP5", cap: "GEN.23584", cfr: "42 CFR §493.1239", aabb: "8.1", cola: "", clep: "QMS S5, QMS S6, DSR S1" },

  // ─── ALTERNATIVE ASSESSMENT (AAA) sub-block — parking-lot #18 Phase 1 ─────
  // Item #46 above is the umbrella question ("APA in place"). The five items
  // below break out the specific surveyor-expected documentation per CMS
  // §493.1236(c)(1) and CAP COM.01500: documented method, cadence, acceptance
  // criteria, director review, and retention. New IDs (169-173) preserve
  // existing persisted scan data that keys on ID.
  { id: 169, domain: "Proficiency Testing", question: "Each unregulated analyte assigned a documented alternative assessment method (split-sample, blind replicate, peer-group, manufacturer-assayed material, or other director-approved method)?", tjc: "QSA.01.05.01 EP1", cap: "COM.01500", cfr: "42 CFR §493.1236(c)(1)", aabb: "5.1.10.4", cola: "PT 3-4", clep: "PT S3" },
  { id: 170, domain: "Proficiency Testing", question: "Alternative assessment performed at least twice per year per unregulated analyte (≥2/yr cadence per CMS §493.1236(c)(1))?", tjc: "QSA.01.05.01 EP2", cap: "COM.01500", cfr: "42 CFR §493.1236(c)(1)", aabb: "5.1.10.4", cola: "PT 4", clep: "PT S3" },
  { id: 171, domain: "Proficiency Testing", question: "Acceptance criteria defined and pass/fail determinations recorded for each AAA event, with corrective action documented when failure occurs?", tjc: "QSA.01.05.01 EP3", cap: "COM.01700", cfr: "42 CFR §493.1236(c)(1)", aabb: "5.1.10.4, 5.1.10, 9.1", cola: "PT 4, QA 3", clep: "PT S11, PT S12, PT S10" },
  { id: 172, domain: "Proficiency Testing", question: "Laboratory director or designee reviews and signs AAA records at defined intervals?", tjc: "LD.04.05.01 EP1", cap: "COM.01700", cfr: "42 CFR §493.1236(c)(1)", aabb: "", cola: "", clep: "PT S10" },
  { id: 173, domain: "Proficiency Testing", question: "AAA records retained at least 2 years matching PT retention under §493.1105(a)(4)?", tjc: "DC.02.04.01 EP1", cap: "GEN.20377", cfr: "42 CFR §493.1105(a)(4)", aabb: "", cola: "PT 18, QA 22" },
];

export const DOMAIN_COLORS: Record<ScanDomain, string> = {
  "Quality Systems & QC": "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/30 dark:text-blue-300 dark:border-blue-800",
  "Calibration & Verification": "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/30 dark:text-teal-300 dark:border-teal-800",
  "Proficiency Testing": "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/30 dark:text-violet-300 dark:border-violet-800",
  "Personnel & Competency": "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/30 dark:text-orange-300 dark:border-orange-800",
  "Test Management & Procedures": "bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-950/30 dark:text-cyan-300 dark:border-cyan-800",
  "Equipment & Maintenance": "bg-yellow-50 text-yellow-700 border-yellow-200 dark:bg-yellow-950/30 dark:text-yellow-300 dark:border-yellow-800",
  "Safety & Environment": "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/30 dark:text-red-300 dark:border-red-800",
  "Blood Bank & Transfusion": "bg-pink-50 text-pink-700 border-pink-200 dark:bg-pink-950/30 dark:text-pink-300 dark:border-pink-800",
  "Point of Care Testing": "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/30 dark:text-indigo-300 dark:border-indigo-800",
  "Leadership & Governance": "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-800",
};

export const STATUS_COLORS: Record<ScanStatus, string> = {
  "Compliant": "bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/30 dark:text-emerald-300",
  "Needs Attention": "bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/30 dark:text-amber-300",
  "Immediate Action": "bg-red-50 text-red-700 border-red-300 dark:bg-red-950/30 dark:text-red-300",
  "N/A": "bg-muted text-muted-foreground border-border",
  "Not Assessed": "bg-background text-muted-foreground border-border",
};

// BUG-135: a passing VeritaCheck study is linked to an item as evidence and leaves the status to the lab. A VeritaCheck mark the
// admin correction moved back keeps its study link too (completion_source 'admin_correction' with a /study/ link).
export function isVeritaCheckEvidence(source?: string | null, link?: string | null): boolean {
  return source === "veritacheck_evidence" || (source === "admin_correction" && !!link && link.startsWith("/study/"));
}
