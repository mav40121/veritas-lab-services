// Intake templates (Michael 2026-12-30: "Design all the templates. Staffing. Equipment. Test menu. Anything we allow them
// to submit and we put it for them", "Make them downloads from the site also", option 1; the bar he set: "easy for them,
// mistakes are unlikely, and you can read it"). Blank workbooks a laboratory fills in and sends back so Veritas loads the
// data for them. Each template's About copy is written for its own product (Excel standard rule 5); only the structure is
// shared, in server/intakeTemplates.ts. The public page (client/src/pages/DataTemplatesPage.tsx) lists these.
//
// Columns map to fields our loaders and screens take (seed-map, the staff roster, equipment and schedules, inventory, QC
// lots, quizzes, VeritaDC loads, PT enrollments, VeritaQA plans). A name the lab would retype (a person, test, instrument,
// piece of equipment or quiz) is a dropdown of what it typed on another sheet of the same workbook (listFrom), and a fixed
// choice is a dropdown in plain words (list). Examples sit only on the Column Guide sheet, never in a data row, so no
// example can be loaded by mistake. Complexity is the laboratory's own statement, or "Not sure" for us to look up and
// confirm with them; it is never filled in for them.

export interface IntakeColumn {
  h: string;            // header; a trailing " *" marks it needed
  w: number;            // column width
  req?: boolean;
  guide: string;        // what to enter (Column Guide sheet)
  list?: string;        // a fixed list in INTAKE_LISTS
  listFrom?: { sheet: string; cols: string[]; rows: number }; // a dropdown of what was typed on another sheet
  type?: "date" | "number" | "whole";
  example?: string;     // Column Guide only
}
export interface IntakeSheet {
  name: string;
  rows: number;
  optional?: boolean;
  freeze?: { x: number; y: number };
  cols?: IntakeColumn[];
  // A grid of X marks: columns headed from another sheet (fromSheet) or typed by the lab (typedHeader), rows labeled
  // from another sheet (rowLabelFrom).
  matrix?: { count: number; fromSheet?: string; fromCol?: string; label?: string; rowLabelFrom?: { sheet: string; cols: string[] };
    rowLabel?: string; typedHeader?: boolean; headerHint?: string };
}
export interface IntakeTemplate {
  key: string;
  file: string;
  title: string;
  who: string;
  about: { intro: string; steps: string[]; source: string; gaps: string };
  sheets: IntakeSheet[];
}

export const INTAKE_LISTS: Record<string, string[]> = {
  yesNo: ["Yes", "No"],
  signIn: ["Staff sign-in", "Admin sign-in", "No sign-in"],
  complexityWMH: ["Waived", "Moderate", "High"],
  cliaRole: ["LD Laboratory director", "CC Clinical consultant", "TC Technical consultant", "TS Technical supervisor",
    "GS General supervisor", "TP Testing personnel"],
  cmsSpecialty: ["All specialties", "Bacteriology", "Mycobacteriology", "Mycology", "Parasitology", "Virology", "Diagnostic Immunology",
    "Chemistry", "Hematology", "Immunohematology", "Radiobioassay", "Cytology", "Histopathology", "Dermatopathology",
    "Ophthalmic Pathology", "Oral Pathology", "Histocompatibility", "Clinical Cytogenetics"],
  daysOfWeek: ["Every day", "Mon-Fri", "Mon-Sat", "Other (say which in Notes)"],
  recordedAs: ["Existing staff", "New hire"],
  degree: ["MD", "DO", "PhD", "MS", "BS / BA", "AS", "High School / GED", "Other"],
  instCategory: ["Chemistry", "Immunoassay", "Hematology", "Coagulation", "Blood Gas", "Urinalysis", "Blood Bank", "Point of Care",
    "Microbiology", "Molecular", "Immunology / Protein", "Endocrinology / Immunoassay", "Toxicology / TDM", "ESR", "Fecal Testing",
    "Manual Procedures", "Histology", "Genetics"],
  instRole: ["Primary", "Backup", "Satellite", "POC"],
  specialty: ["General Chemistry", "Hematology", "Coagulation", "Urinalysis", "Blood Gas", "Blood Bank", "Microbiology", "Bacteriology",
    "Mycobacteriology", "Mycology", "Parasitology", "Virology", "Immunology", "Endocrinology", "Toxicology", "Molecular",
    "Histopathology", "Genetics", "Other"],
  complexity: ["Waived", "Moderate", "High", "Not sure: look it up and ask us"],
  mark: ["X"],
  sex: ["Any", "Female", "Male"],
  ageUnit: ["Days", "Months", "Years"],
  schedType: ["Preventive maintenance", "Function check", "Calibration", "Service"],
  frequency: ["Daily", "Weekly", "Monthly", "Quarterly", "Semiannual", "Annual", "Every N days", "No set interval"],
  qcLevel: ["Low", "Mid", "High"],
  sdRange: ["2", "3"],
  stockCategory: ["Reagent", "Control", "Calibrator", "Consumable", "Supply"],
  docType: ["Policy", "Procedure", "Form", "Job aid", "IQCP", "Manufacturer insert", "Template", "Attachment", "Other"],
  reviewInterval: ["6 months", "12 months", "24 months", "No set review"],
  qType: ["Multiple choice", "True / False", "Select all that apply", "Numeric"],
  tolType: ["Absolute", "Percent"],
  ptVendor: ["CAP", "API", "WSLH", "Other"],
  qaUnit: ["%", "count", "minutes", "hours", "days", "ratio", "per 1,000", "rate"],
  qaDirection: ["Lower is better", "Higher is better"],
};


const NO_PHI = "Do not put patient information anywhere in this file: no patient names, medical record numbers, dates of birth or accession numbers.";
const SEND = "When it is filled in, email the file to info@veritaslabservices.com, or to your VeritaAssure contact. We load it into your account and write back when it is in.";

export const INTAKE_TEMPLATES: IntakeTemplate[] = [
  {
    key: "staff-roster",
    file: "VeritaAssure Staff Roster Template.xlsx",
    title: "VeritaAssure® | VeritaStaff™ Staff Roster and Sign-ins Template",
    who: "Laboratory manager or director",
    about: {
      intro: "This template collects your laboratory's testing personnel so we can load them into VeritaStaff™ for you. The roster drives the CMS 209 personnel report, competency due dates in VeritaComp™ and who receives a sign-in. Everything in it comes from your own records; the laboratory director or designee remains responsible for each person's qualifications and CLIA roles.",
      steps: [
        "1. Fill in your laboratory's name, CLIA number and a contact person on the Laboratory sheet.",
        "2. On the Staff sheet, add one row per person. Columns marked * are needed. Where a cell has a small arrow, pick from its list.",
        "3. On the CLIA Roles sheet, add one row for each role a person holds on your CMS 209: pick the person, then the role. For a technical consultant or technical supervisor, also pick the specialty; a person who covers three specialties gets three rows. Testing personnel need no specialty.",
        "4. On the Who Tests on What sheet, the people fill in from the Staff sheet. Type each instrument or manual method across the yellow top row, then mark X where a person tests on it.",
        "5. " + SEND,
      ],
      source: "Built from the fields VeritaStaff™ stores for each person and the six CMS 209 positions (42 CFR 493 Subpart M), plus the email and sign-in choice we need to send invitations.",
      gaps: "Licenses, diplomas and certificates are attached to each person as documents after loading; list them here and send the files separately if you want us to attach them. " + NO_PHI + " If a column you need is missing, write to info@veritaslabservices.com.",
    },
    sheets: [
      { name: "Staff", rows: 300, freeze: { x: 2, y: 1 }, cols: [
        { h: "Last Name *", w: 18, req: true, guide: "Legal last name as it appears on credentials.", example: "Rivera" },
        { h: "First Name *", w: 16, req: true, guide: "First name.", example: "Dana" },
        { h: "Middle Initial", w: 9, guide: "Optional.", example: "L" },
        { h: "Position / Job Title", w: 24, guide: "The person's job title at your laboratory. For our reference; it does not set a CLIA role.", example: "Medical Laboratory Scientist II" },
        { h: "Credentials", w: 20, guide: "Certifications and degree as the person writes them after their name.", example: "MLS(ASCP), BS" },
        { h: "Highest Degree", w: 16, list: "degree", guide: "Highest degree held.", example: "BS / BA" },
        { h: "Email (for sign-in)", w: 28, guide: "Work email. Needed for a staff or admin sign-in.", example: "dana.rivera@hospital.org" },
        { h: "Sign-in", w: 14, list: "signIn", guide: "Staff sign-in: reads and signs their own items. Admin sign-in: manages the account. No sign-in: on the roster only.", example: "Staff sign-in" },
        { h: "Hire Date", w: 13, type: "date", guide: "Date hired at this laboratory.", example: "03/15/2021" },
        { h: "Performs Patient Testing *", w: 12, req: true, list: "yesNo", guide: "Yes if the person tests patient specimens. People marked No stay on the CMS 209 but are left out of competency lists.", example: "Yes" },
        { h: "Highest Complexity Tested *", w: 13, req: true, list: "complexityWMH", guide: "The highest complexity test the person performs.", example: "High" },
        { h: "Already Testing Here?", w: 15, list: "recordedAs", guide: "Existing staff: already testing before your records start in VeritaAssure. New hire: starts with an initial competency.", example: "Existing staff" },
        { h: "Licenses and Certificates to Attach", w: 30, guide: "Optional. List each document (for example: state license with its expiration date). Send the files with this workbook.", example: "State license exp 06/30/2027" },
      ] },
      { name: "CLIA Roles", rows: 400, freeze: { x: 1, y: 1 }, cols: [
        { h: "Person *", w: 30, req: true, listFrom: { sheet: "Staff", cols: ["A", "B"], rows: 300 }, guide: "Pick from the people on the Staff sheet.", example: "Rivera, Dana" },
        { h: "CLIA Role *", w: 26, req: true, list: "cliaRole", guide: "The position as it appears on your CMS 209.", example: "TS Technical supervisor" },
        { h: "Specialty (TC and TS)", w: 24, list: "cmsSpecialty", guide: "For a technical consultant or technical supervisor: the specialty they cover, one per row. All specialties if they cover every specialty you test in.", example: "Hematology" },
      ] },
      { name: "Who Tests on What", rows: 300, matrix: { rowLabelFrom: { sheet: "Staff", cols: ["A", "B"] }, rowLabel: "Person (from the Staff sheet)", count: 30, typedHeader: true, headerHint: "Type instrument or method" } },
    ],
  },
  {
    key: "test-menu",
    file: "VeritaAssure Instruments and Test Menu Template.xlsx",
    title: "VeritaAssure® | VeritaMap® Instruments and Test Menu Template",
    who: "Department leads or laboratory manager",
    about: {
      intro: "This template collects your instruments and the tests each one runs so we can build your VeritaMap® for you. Your test menu drives performance verification in VeritaCheck®, competency methods in VeritaComp™, PT coverage in VeritaPT™ and the survey readiness view. The laboratory states each test's complexity; it decides PT enrollment, verification, competency and personnel requirements, so we never guess it.",
      steps: [
        "1. Fill in the Laboratory sheet.",
        "2. On the Instruments sheet, add one row per analyzer or manual method, using the name your staff call it (for example Atellica 1, Atellica 2). Two analyzers of the same model get two rows.",
        "3. On the Test Menu sheet, add one row per test. The instrument columns across the top fill in from the Instruments sheet; mark X under every instrument that runs the test.",
        "4. Complexity: pick Waived, Moderate or High as your laboratory has it. If you are not sure, pick Not sure: we look up the FDA CLIA categorization and send it to you to confirm before loading.",
        "5. Optional, and often filled in by the medical director or designee: Ranges and Critical Values, one row per test and band (a test with one range for everyone needs one row with Sex Any and no ages; AM and PM cortisol or a hormone by cycle phase need a row per band), and AMR, one row per test and instrument. Pick the test and instrument from the lists; they come from the first two sheets.",
        "6. " + SEND,
      ],
      source: "Built from the fields a VeritaMap® instrument, test, range band and AMR carry. Complexity values are the three CLIA categories (42 CFR 493.5). Reference ranges, critical values and AMR are your laboratory's own verified values (42 CFR 493.1253); VeritaAssure never fills them in from a manufacturer or another laboratory, and the medical director or designee attests each range in VeritaMap® after loading.",
      gaps: "The Test Menu sheet has 30 instrument columns; if you have more, send a second copy for the rest. One-sided ranges are fine: leave the low or the high blank. " + NO_PHI + " If something you need is missing, write to info@veritaslabservices.com.",
    },
    sheets: [
      { name: "Instruments", rows: 100, freeze: { x: 1, y: 1 }, cols: [
        { h: "Instrument Name (as your staff call it) *", w: 30, req: true, guide: "The name you want on screens and reports. Make each one different.", example: "Atellica 1" },
        { h: "Manufacturer *", w: 20, req: true, guide: "Manufacturer.", example: "Siemens Healthineers" },
        { h: "Model *", w: 22, req: true, guide: "Model as the manufacturer names it.", example: "Atellica Solution" },
        { h: "Serial Number", w: 18, guide: "Optional; tells two analyzers of one model apart.", example: "" },
        { h: "Department", w: 22, list: "instCategory", guide: "The department the instrument belongs to.", example: "Chemistry" },
        { h: "Role", w: 11, list: "instRole", guide: "Primary, Backup, Satellite or POC (point of care).", example: "Primary" },
        { h: "Location", w: 22, guide: "Optional: room, floor or site.", example: "Core lab, 2nd floor" },
        { h: "Notes", w: 30, guide: "Anything we should know when loading it.", example: "" },
      ] },
      { name: "Test Menu", rows: 400, freeze: { x: 1, y: 1 }, cols: [
        { h: "Test Name *", w: 28, req: true, guide: "The test as it appears on your menu.", example: "Sodium" },
        { h: "Specialty *", w: 18, req: true, list: "specialty", guide: "The specialty the test falls under.", example: "General Chemistry" },
        { h: "Complexity *", w: 18, req: true, list: "complexity", guide: "Waived, Moderate or High as your laboratory has it, or Not sure for us to look up and confirm with you.", example: "Moderate" },
        { h: "Specimen Type", w: 16, guide: "Optional: serum, plasma, whole blood, urine, CSF and so on.", example: "Serum/plasma" },
      ], matrix: { fromSheet: "Instruments", fromCol: "A", count: 30, label: "Instrument" } },
      { name: "Ranges and Critical Values", optional: true, rows: 500, freeze: { x: 1, y: 1 }, cols: [
        { h: "Test Name *", w: 24, req: true, listFrom: { sheet: "Test Menu", cols: ["A"], rows: 400 }, guide: "Pick from the tests on the Test Menu sheet.", example: "Cortisol" },
        { h: "Specimen Type", w: 14, guide: "Leave blank if the range applies to every specimen type.", example: "Serum" },
        { h: "Sex", w: 9, list: "sex", guide: "Any, Female or Male.", example: "Any" },
        { h: "Age From", w: 9, type: "number", guide: "Lower age of the band. Blank means from birth.", example: "18" },
        { h: "Age To", w: 9, type: "number", guide: "Upper age of the band. Blank means no upper limit.", example: "" },
        { h: "Age Unit", w: 9, list: "ageUnit", guide: "Days, Months or Years, for both ages.", example: "Years" },
        { h: "Collection Condition", w: 16, guide: "Optional: AM, PM, Follicular phase, Midcycle, Luteal phase, Postmenopausal, Pregnancy by trimester, or your own words.", example: "AM" },
        { h: "Units", w: 11, guide: "Units the range is reported in.", example: "ug/dL" },
        { h: "Reference Low", w: 11, guide: "Low end of your verified range.", example: "6.2" },
        { h: "Reference High", w: 11, guide: "High end.", example: "19.4" },
        { h: "Critical Low", w: 11, guide: "Your adopted critical low, if any.", example: "" },
        { h: "Critical High", w: 11, guide: "Your adopted critical high, if any.", example: "" },
        { h: "Critical Values Approved On", w: 14, type: "date", guide: "Date your medical executive committee or equivalent approved them, if known.", example: "" },
        { h: "Notes", w: 28, guide: "Anything we should know (source study, comments to print).", example: "" },
      ] },
      { name: "AMR", optional: true, rows: 500, freeze: { x: 2, y: 1 }, cols: [
        { h: "Test Name *", w: 24, req: true, listFrom: { sheet: "Test Menu", cols: ["A"], rows: 400 }, guide: "Pick from the tests on the Test Menu sheet.", example: "Glucose" },
        { h: "Instrument Name *", w: 22, req: true, listFrom: { sheet: "Instruments", cols: ["A"], rows: 100 }, guide: "Pick from the Instruments sheet.", example: "Atellica 1" },
        { h: "Specimen Type", w: 14, guide: "Blank if the same for every specimen type.", example: "Serum/plasma" },
        { h: "AMR Low", w: 10, guide: "Low end of the analytical measurement range.", example: "10" },
        { h: "AMR High", w: 10, guide: "High end.", example: "700" },
        { h: "Reportable Low", w: 11, guide: "If your reportable range differs from the AMR.", example: "" },
        { h: "Reportable High", w: 11, guide: "If it differs (for example with dilution).", example: "" },
        { h: "Maximum Dilution", w: 11, guide: "For example 1:10.", example: "" },
        { h: "Notes", w: 28, guide: "Anything we should know.", example: "" },
      ] },
    ],
  },
  {
    key: "equipment",
    file: "VeritaAssure Equipment and Maintenance Template.xlsx",
    title: "VeritaAssure® | VeritaMaintain™ Equipment and Maintenance Template",
    who: "Laboratory manager, department leads or biomedical engineering",
    about: {
      intro: "This template collects your laboratory equipment and its maintenance schedules so we can set up VeritaMaintain™ for you. Analyzers on your test menu and the rest of the equipment you maintain (centrifuges, refrigerators, freezers, incubators, pipettes, heating blocks, microscopes) all belong here.",
      steps: [
        "1. Fill in the Laboratory sheet.",
        "2. Equipment: one row per piece of equipment. If it is an analyzer on your test menu, give its instrument name in the VeritaMap® Instrument column so the two are linked.",
        "3. Maintenance Schedules: one row per schedule (daily maintenance, monthly maintenance, annual PM by the vendor, calibration). One piece of equipment can have several; pick it from the list, which comes from the Equipment sheet.",
        "4. Checklist steps are optional: list the steps one per line in the cell if you want a checklist recorded with each completion.",
        "5. " + SEND,
      ],
      source: "Built from the fields a VeritaMaintain™ equipment record and schedule carry. Your manufacturer's instructions for use (IFU) and your procedures decide what maintenance is due and how often.",
      gaps: "Past maintenance records are not on this template; your records from before stay where they are, and VeritaMaintain™ starts from the next due date you give. " + NO_PHI + " If something you need is missing, write to info@veritaslabservices.com.",
    },
    sheets: [
      { name: "Equipment", rows: 300, freeze: { x: 1, y: 1 }, cols: [
        { h: "Equipment Name *", w: 28, req: true, guide: "How your staff refer to it. Make each one different.", example: "Chemistry refrigerator 1" },
        { h: "Manufacturer", w: 18, guide: "Manufacturer.", example: "Thermo Fisher" },
        { h: "Model", w: 18, guide: "Model.", example: "" },
        { h: "Serial Number", w: 16, guide: "Serial number.", example: "" },
        { h: "Asset Tag", w: 12, guide: "Your facility's asset or biomed tag, if any.", example: "" },
        { h: "Location", w: 20, guide: "Room, department or site.", example: "Chemistry" },
        { h: "Placed in Service", w: 13, type: "date", guide: "Date it went into service, if known.", example: "" },
        { h: "Service Vendor", w: 20, guide: "Who services it.", example: "" },
        { h: "Service Contract", w: 24, guide: "Contract number, phone, coverage.", example: "" },
        { h: "VeritaMap® Instrument", w: 20, guide: "If it is an analyzer on your test menu, its instrument name there.", example: "" },
        { h: "IFU Link", w: 24, guide: "Optional web link to the manufacturer's instructions for use.", example: "" },
        { h: "Notes", w: 24, guide: "Anything we should know.", example: "" },
      ] },
      { name: "Maintenance Schedules", rows: 600, freeze: { x: 2, y: 1 }, cols: [
        { h: "Equipment Name *", w: 26, req: true, listFrom: { sheet: "Equipment", cols: ["A"], rows: 300 }, guide: "Pick from the Equipment sheet.", example: "Chemistry refrigerator 1" },
        { h: "Schedule Name *", w: 26, req: true, guide: "What the schedule is, in your words.", example: "Daily temperature check" },
        { h: "Type", w: 20, list: "schedType", guide: "Preventive maintenance, Function check, Calibration or Service.", example: "Function check" },
        { h: "Frequency *", w: 15, req: true, list: "frequency", guide: "How often it is due.", example: "Daily" },
        { h: "Every N Days", w: 10, type: "whole", guide: "Only with Every N days: the number of days, 1 to 3650.", example: "" },
        { h: "Days Due (daily only)", w: 18, list: "daysOfWeek", guide: "Only for Daily: Every day, Mon-Fri or Mon-Sat. Other: say which days in Notes.", example: "Mon-Fri" },
        { h: "Next Due Date", w: 13, type: "date", guide: "When it is next due. Blank for daily.", example: "" },
        { h: "Checklist Steps (one per line)", w: 40, guide: "Optional checklist recorded at each completion. Press Alt+Enter for a new line in the cell.", example: "Record temperature; Check door seal" },
        { h: "Notes", w: 24, guide: "Anything we should know.", example: "" },
      ] },
    ],
  },
  {
    key: "qc-materials",
    file: "VeritaAssure QC Materials Template.xlsx",
    title: "VeritaAssure® | VeritaQC™ QC Materials Template",
    who: "Department leads or QC coordinator",
    about: {
      intro: "This template collects the quality control lots you run so we can set them up in VeritaQC™ for you: the control material, lot, level and the manufacturer's mean and SD for each analyte on each instrument. QC results themselves are recorded in VeritaQC™, or loaded from an export of your instrument or middleware.",
      steps: [
        "1. Fill in the Laboratory sheet.",
        "2. One row per analyte, level, lot and instrument, from the control's package insert or assay sheet.",
        "3. Use the test and instrument names from your test menu template.",
        "4. " + SEND,
      ],
      source: "Built from the fields a VeritaQC™ control lot carries. The values come from your control manufacturer's insert; your laboratory establishes its own mean and SD for its QC rules (42 CFR 493.1256).",
      gaps: "If you want past QC results loaded, send the export from your instrument or middleware with this workbook, and tell us which file holds which lot. " + NO_PHI + " If something you need is missing, write to info@veritaslabservices.com.",
    },
    sheets: [
      { name: "QC Lots", rows: 600, freeze: { x: 1, y: 1 }, cols: [
        { h: "Analyte *", w: 22, req: true, guide: "As on your test menu.", example: "Potassium" },
        { h: "Instrument *", w: 18, req: true, guide: "As on your Instruments sheet.", example: "Atellica 1" },
        { h: "Control Manufacturer", w: 18, guide: "Manufacturer of the control.", example: "Bio-Rad" },
        { h: "Control Material", w: 22, guide: "Product name.", example: "Multiqual" },
        { h: "Lot Number *", w: 14, req: true, guide: "Control lot.", example: "45670" },
        { h: "Level *", w: 9, req: true, list: "qcLevel", guide: "Low, Mid or High.", example: "Low" },
        { h: "Manufacturer Mean *", w: 12, req: true, type: "number", guide: "From the insert.", example: "3.1" },
        { h: "Manufacturer SD *", w: 12, req: true, type: "number", guide: "From the insert; greater than 0.", example: "0.12" },
        { h: "Insert Range (SD)", w: 10, list: "sdRange", guide: "Whether the insert's range is 2 SD or 3 SD.", example: "2" },
        { h: "Insert Range Low", w: 11, guide: "Optional.", example: "" },
        { h: "Insert Range High", w: 11, guide: "Optional.", example: "" },
        { h: "Units", w: 10, guide: "Units.", example: "mmol/L" },
        { h: "Opened On", w: 12, type: "date", guide: "Date the lot was put in use.", example: "" },
        { h: "Expiration Date", w: 12, type: "date", guide: "Lot expiration.", example: "" },
      ] },
    ],
  },
  {
    key: "inventory",
    file: "VeritaAssure Inventory Template.xlsx",
    title: "VeritaAssure® | VeritaStock™ Inventory Template",
    who: "Laboratory manager or supply lead",
    about: {
      intro: "This template collects the reagents, controls, calibrators and supplies you stock so we can set up VeritaStock™ for you, with the counts and reorder points that drive your reorder list.",
      steps: [
        "1. Fill in the Laboratory sheet.",
        "2. Items: one row per item you order. Catalog Number is how we match an item when you send an update later.",
        "3. Units: Order Unit is what you buy (case, box); Count Unit is what you count on the shelf (kit, pack); Units per Order Unit links them.",
        "4. Histology laboratories: list tissue types and suppliers on the Tissue Catalog sheet; everyone else can leave it blank.",
        "5. " + SEND,
      ],
      source: "Built from the fields a VeritaStock™ item carries. Quantities and reorder points are yours; VeritaStock™ works out days of stock from them.",
      gaps: "Lot numbers and expirations can be added now or recorded as each lot arrives. " + NO_PHI + " If something you need is missing, write to info@veritaslabservices.com.",
    },
    sheets: [
      { name: "Items", rows: 800, freeze: { x: 1, y: 1 }, cols: [
        { h: "Item Name *", w: 30, req: true, guide: "As your staff call it.", example: "Sodium reagent pack" },
        { h: "Catalog Number", w: 16, guide: "Vendor catalog number.", example: "" },
        { h: "Vendor", w: 18, guide: "Who you order from.", example: "" },
        { h: "Category", w: 13, list: "stockCategory", guide: "Reagent, Control, Calibrator, Consumable or Supply.", example: "Reagent" },
        { h: "Department", w: 16, guide: "Department that uses it.", example: "Chemistry" },
        { h: "Storage Location", w: 18, guide: "Where it is kept.", example: "Chemistry refrigerator 1" },
        { h: "Order Unit", w: 11, guide: "What you buy: case, box, each.", example: "Case" },
        { h: "Count Unit", w: 11, guide: "What you count on the shelf.", example: "Kit" },
        { h: "Units per Order Unit", w: 11, type: "number", guide: "How many count units come in one order unit.", example: "4" },
        { h: "Quantity on Hand", w: 11, type: "number", guide: "Current count, in count units.", example: "" },
        { h: "Reorder Point", w: 11, type: "number", guide: "Reorder when on hand falls to this, in count units.", example: "" },
        { h: "Lead Time (days)", w: 10, type: "whole", guide: "Days from order to arrival. Blank is 5.", example: "" },
        { h: "Unit Cost", w: 10, type: "number", guide: "Cost per order unit, if you want cost reports.", example: "" },
        { h: "Standing Order", w: 10, list: "yesNo", guide: "Yes if it ships on a standing order.", example: "" },
        { h: "Lot Number", w: 12, guide: "Optional: current lot.", example: "" },
        { h: "Expiration Date", w: 12, type: "date", guide: "Optional: current lot's expiration.", example: "" },
        { h: "Notes", w: 22, guide: "Anything we should know.", example: "" },
      ] },
      { name: "Tissue Catalog", rows: 300, freeze: { x: 1, y: 1 }, cols: [
        { h: "Tissue Type *", w: 30, req: true, guide: "Histology laboratories only.", example: "" },
        { h: "Supplier", w: 30, guide: "Supplier.", example: "" },
      ] },
    ],
  },
  {
    key: "documents",
    file: "VeritaAssure Documents Index Template.xlsx",
    title: "VeritaAssure® | VeritaDC™ Documents Index Template",
    who: "Quality or document coordinator",
    about: {
      intro: "This template lists the policies, procedures and forms you send us so we can load them into VeritaDC™ with their numbers, dates and review schedule kept. Send the documents themselves in a zip file with this index; one row per file.",
      steps: [
        "1. Fill in the Laboratory sheet.",
        "2. One row per document. File Name must match the file in your zip exactly, so we can pair them.",
        "3. Manual Folder is where it lives in your manual, folders separated by >, for example Chemistry > Quality Control.",
        "4. If you are moving from MediaLab or PolicyStat, send their export instead and leave this index blank: we load those exports as they are, signatures included.",
        "5. " + SEND,
      ],
      source: "Built from the fields VeritaDC™ keeps for a loaded document: number, title, version, effective date, last approval or review, next review and review interval.",
      gaps: "Read-and-sign history from a paper system is not on this template; tell us what you have and we will say how it can be loaded. " + NO_PHI + " If something you need is missing, write to info@veritaslabservices.com.",
    },
    sheets: [
      { name: "Documents", rows: 1000, freeze: { x: 1, y: 1 }, cols: [
        { h: "File Name *", w: 32, req: true, guide: "Exactly as in your zip, with its extension.", example: "CHEM-QC-001 Quality Control.docx" },
        { h: "Document Number *", w: 16, req: true, guide: "Your document number; unique in the laboratory.", example: "CHEM-QC-001" },
        { h: "Title *", w: 32, req: true, guide: "Document title.", example: "Quality Control" },
        { h: "Document Type", w: 16, list: "docType", guide: "Policy, Procedure, Form, Job aid, IQCP, Manufacturer insert, Template, Attachment or Other.", example: "Procedure" },
        { h: "Version", w: 9, guide: "As major.minor, for example 3.0, if you number versions.", example: "3.0" },
        { h: "Effective Date *", w: 13, req: true, type: "date", guide: "Date the current version took effect.", example: "" },
        { h: "Last Approval or Review", w: 13, type: "date", guide: "Date it was last approved or reviewed.", example: "" },
        { h: "Next Review Due", w: 13, type: "date", guide: "When the next review is due.", example: "" },
        { h: "Review Interval", w: 13, list: "reviewInterval", guide: "How often it is reviewed.", example: "12 months" },
        { h: "Author (position)", w: 22, guide: "Position of the author or owner, not a name.", example: "Chemistry Supervisor" },
        { h: "Manual Folder *", w: 28, req: true, guide: "Folders separated by >.", example: "Chemistry > Quality Control" },
        { h: "Also Filed In", w: 24, guide: "Other folders it should appear in, separated by ;.", example: "" },
      ] },
    ],
  },
  {
    key: "quizzes",
    file: "VeritaAssure Competency Quiz Template.xlsx",
    title: "VeritaAssure® | VeritaComp™ Competency Quiz Template",
    who: "Technical consultant, technical supervisor or educator",
    about: {
      intro: "This template collects competency quizzes so we can build them in VeritaComp™ for you. A quiz assesses problem-solving skills, CLIA competency element 6 (42 CFR 493.1413(b)(8)(vi) and 493.1451(b)(8)(vi)). Your laboratory sets the passing score; CLIA sets none.",
      steps: [
        "1. Fill in the Laboratory sheet.",
        "2. Quizzes: one row per quiz, with the program or method it belongs to and its passing score.",
        "3. Questions: one row per question, with the quiz title it belongs to. Answer letters follow the options in order: the first option is A.",
        "4. Numeric questions give the right number and how close an answer must be.",
        "5. " + SEND,
      ],
      source: "Built from the question types VeritaComp™ grades: multiple choice, true or false, select all that apply, and numeric.",
      gaps: "Pictures for a question can be sent with the workbook; name the file after the quiz and question number. " + NO_PHI + " If something you need is missing, write to info@veritaslabservices.com.",
    },
    sheets: [
      { name: "Quizzes", rows: 100, freeze: { x: 1, y: 1 }, cols: [
        { h: "Quiz Title *", w: 34, req: true, guide: "Each quiz title once.", example: "Chemistry Annual Quiz 2027" },
        { h: "Program or Department", w: 22, guide: "The competency program it belongs to.", example: "Chemistry" },
        { h: "Instrument or Method", w: 22, guide: "The method it assesses, as on your test menu.", example: "Atellica 1" },
        { h: "Passing Score (%) *", w: 11, req: true, type: "whole", guide: "A whole percent from 1 to 100, set by your laboratory.", example: "100" },
        { h: "Retake Automatically After a Fail", w: 13, list: "yesNo", guide: "Yes opens the next attempt as soon as one is failed.", example: "No" },
      ] },
      { name: "Questions", rows: 1000, freeze: { x: 2, y: 1 }, cols: [
        { h: "Quiz Title *", w: 28, req: true, listFrom: { sheet: "Quizzes", cols: ["A"], rows: 100 }, guide: "Pick from the Quizzes sheet.", example: "Chemistry Annual Quiz 2027" },
        { h: "Question # *", w: 8, req: true, type: "whole", guide: "1, 2, 3 within the quiz.", example: "1" },
        { h: "Question Type *", w: 16, req: true, list: "qType", guide: "Multiple choice, True / False, Select all that apply or Numeric.", example: "Multiple choice" },
        { h: "Question *", w: 44, req: true, guide: "The question text.", example: "A potassium result is flagged hemolyzed. What is the next step?" },
        { h: "Option A", w: 22, guide: "First option.", example: "" },
        { h: "Option B", w: 22, guide: "Second option.", example: "" },
        { h: "Option C", w: 22, guide: "Optional.", example: "" },
        { h: "Option D", w: 22, guide: "Optional.", example: "" },
        { h: "Option E", w: 22, guide: "Optional.", example: "" },
        { h: "Option F", w: 22, guide: "Optional.", example: "" },
        { h: "Correct Answer *", w: 12, req: true, guide: "The letter (A), letters for select all (A,C), or the number for numeric.", example: "B" },
        { h: "Tolerance (numeric)", w: 11, type: "number", guide: "Numeric only: how far from the answer still counts as right.", example: "" },
        { h: "Tolerance Type", w: 11, list: "tolType", guide: "Absolute or Percent.", example: "" },
        { h: "Units (numeric)", w: 10, guide: "Numeric only.", example: "" },
        { h: "Explanation", w: 34, guide: "Shown after the attempt, when the quiz shows answers.", example: "" },
      ] },
    ],
  },
  {
    key: "pt-enrollment",
    file: "VeritaAssure PT Enrollment Template.xlsx",
    title: "VeritaAssure® | VeritaPT™ Proficiency Testing Enrollment Template",
    who: "PT coordinator or laboratory manager",
    about: {
      intro: "This template lists the proficiency testing programs your laboratory is enrolled in so we can set up VeritaPT™ for you. PT results are loaded from your PT provider's own reports or exports, which you send with this workbook.",
      steps: [
        "1. Fill in the Laboratory sheet.",
        "2. One row per program you are enrolled in, from your enrollment confirmation.",
        "3. Send your provider's result files or evaluation reports for the events you want loaded. API AnalyteDetail exports load as they are.",
        "4. " + SEND,
      ],
      source: "Built from the fields a VeritaPT™ enrollment carries. Regulated analytes and their PT requirements are in 42 CFR 493 Subpart I.",
      gaps: NO_PHI + " If something you need is missing, write to info@veritaslabservices.com.",
    },
    sheets: [
      { name: "Enrollments", rows: 200, freeze: { x: 1, y: 1 }, cols: [
        { h: "Provider *", w: 10, req: true, list: "ptVendor", guide: "CAP, API, WSLH or Other.", example: "CAP" },
        { h: "Provider Name (if Other)", w: 20, guide: "Only for Other.", example: "" },
        { h: "Program Name or Code *", w: 28, req: true, guide: "As on your enrollment.", example: "" },
        { h: "Category", w: 18, guide: "For example Chemistry, Hematology.", example: "Chemistry" },
        { h: "Year Enrolled", w: 10, type: "whole", guide: "Enrollment year.", example: "2027" },
        { h: "Analytes Covered", w: 34, guide: "Optional: analytes in the program, separated by commas.", example: "" },
        { h: "Instruments", w: 24, guide: "Which instruments run it, as on your Instruments sheet.", example: "" },
        { h: "Notes", w: 24, guide: "Anything we should know.", example: "" },
      ] },
    ],
  },
  {
    key: "quality-indicators",
    file: "VeritaAssure Quality Indicators Template.xlsx",
    title: "VeritaAssure® | VeritaQA™ Quality Indicators Template",
    who: "Quality manager or laboratory director",
    about: {
      intro: "This template collects your laboratory's quality indicators so we can set up your VeritaQA™ plan: what each department measures, its unit, which way is better, and your benchmarks.",
      steps: [
        "1. Fill in the Laboratory sheet.",
        "2. One row per indicator, grouped by department.",
        "3. Green is your target. Yellow and red are optional warning and action levels.",
        "4. " + SEND,
      ],
      source: "Built from the fields a VeritaQA™ indicator carries. The indicators and benchmarks are your laboratory's own.",
      gaps: "Monthly results are entered in VeritaQA™ after the plan is set up. " + NO_PHI + " If something you need is missing, write to info@veritaslabservices.com.",
    },
    sheets: [
      { name: "Indicators", rows: 300, freeze: { x: 2, y: 1 }, cols: [
        { h: "Department *", w: 18, req: true, guide: "Department the indicator belongs to.", example: "Chemistry" },
        { h: "Indicator *", w: 32, req: true, guide: "What is measured.", example: "Troponin turnaround time, ED" },
        { h: "Unit *", w: 11, req: true, list: "qaUnit", guide: "%, count, minutes, hours, days, ratio, per 1,000 or rate.", example: "minutes" },
        { h: "Better When *", w: 15, req: true, list: "qaDirection", guide: "Lower is better or Higher is better.", example: "Lower is better" },
        { h: "Green Benchmark *", w: 11, req: true, guide: "Your target.", example: "60" },
        { h: "Yellow Benchmark", w: 11, guide: "Optional warning level.", example: "" },
        { h: "Red Benchmark", w: 11, guide: "Optional action level.", example: "" },
        { h: "How It Is Measured", w: 36, guide: "Numerator, denominator, source, what is excluded.", example: "" },
      ] },
    ],
  },
];

/** The template a key names, or undefined. */
export function intakeTemplateByKey(key: string): IntakeTemplate | undefined {
  return INTAKE_TEMPLATES.find((t) => t.key === key);
}

/** The name shown on the page: the title after "VeritaAssure® | ". */
export function intakeTemplateName(t: IntakeTemplate): string {
  const i = t.title.indexOf("| ");
  return i >= 0 ? t.title.slice(i + 2) : t.title;
}
