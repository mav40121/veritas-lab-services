// shared/nysFpf.ts
//
// New York State Facility Personnel Form (NYS CLEP PR 4, Michael 2026-12-18, Q78 = 1). A NYS CLEP laboratory files NYS's own
// Excel workbook, "DOH 709 REV 07102018", at every biennial survey, in addition to the CMS-209 (CLEP Guide, March 2025, p.14,
// "Evaluating Laboratory Personnel"). NYS rejects a copy whose format was altered, so server/nysFpfWorkbook.ts fills NYS's own
// file in place. This file is the one rule for what goes in each row:
//
//   - The code lists, copied exactly from the workbook's hidden "dropdown" sheet (NYSFPF02102023.xlsx as downloaded from
//     wadsworth.org on 2026-12-18): column A Degree, B EDwhere, C JobTitle, D Supervisor and HRS, E NYSlicense, G YRS EXP. The
//     FPF sheet's data validations point at exactly these ranges. Column F of that sheet ("Approveas") is the surveyor's CLEP
//     Review list and is never written.
//   - The row order the FPF instructions (Rev 20180625) ask for: the Laboratory Director first, then the assistant directors,
//     then everyone else. The lab picks each person's job code from NYS's list; VeritaStaff never guesses one, it orders by the
//     code chosen: DI and DI/S, then AD and AD/S, then every other code by last name, then people with no code yet.
//   - Two defaults, each overridden by a stored value: supervisory functions read Y when the person holds an LD, TS, GS or TC CLIA
//     role in VeritaStaff, else N; the department reads the VeritaMap categories of the analyzers VeritaStaff assigns them,
//     joined with "/".
//
// Nothing here is a regulation of its own; the labels below come from the keys at the end of NYS's FPF instructions.

/** NYS's form number, printed in the workbook's cell U10. */
export const NYS_FPF_FORM_NUMBER = "DOH 709 REV 07102018";

export const NYS_FPF_DEGREES = ["MD", "MD,PhD", "DO", "DO,PhD", "DDS", "DMD", "PhD", "MS", "Bach", "Assoc", "Cert", "H.S.", "GED"] as const;
export const NYS_FPF_EDUCATION_LOCATIONS = ["F", "D"] as const;
export const NYS_FPF_JOB_TITLES = [
  "DI", "DI/S", "AD", "AD/S", "MT", "MT/S", "MLT", "CT", "CT/S", "HT", "RT", "RT/S", "RTT", "PF", "S", "PATH", "PATH/S", "MD", "DO",
  "MD/S", "DO/S", "Ph.D", "Ph.D/S", "PathA", "PA", "RN", "LPN", "DDS", "DMD", "DDS/S", "DMD/S", "CONS", "QSM", "QA-SR", "AM",
] as const;
export const NYS_FPF_SUPERVISORY = ["Y", "N"] as const;
export const NYS_FPF_HOURS = ["FT", "PT", "PD"] as const;
export const NYS_FPF_LICENSE_TYPES = [
  "CQ", "MD", "DO", "DDS", "DMD", "PA", "PathA", "CLT", "CCLT", "CT", "CHT", "RT", "RTT", "PF", "RN", "LPN", "CLT-L", "CCLT-L", "CT-L",
  "CHT-L", "CLT-HICO", "CLT-MDMD", "CLT-MDNR", "CLT-CYTO", "CLT-CEIM", "CLT-SCPR",
] as const;
export const NYS_FPF_YEARS_EXPERIENCE = ["<1", "1", "2", "3", "4", "5", "6", ">6"] as const;

export type NysFpfDegree = (typeof NYS_FPF_DEGREES)[number];
export type NysFpfJobTitle = (typeof NYS_FPF_JOB_TITLES)[number];
export type NysFpfYearsExperience = (typeof NYS_FPF_YEARS_EXPERIENCE)[number];

/** What each code means, from the keys in NYS's FPF instructions, for the screen's choices. */
export const NYS_FPF_DEGREE_LABEL: Record<string, string> = {
  MD: "Doctor of Medicine", "MD,PhD": "Doctor of Medicine, Doctor of Philosophy", DO: "Doctor of Osteopathic Medicine",
  "DO,PhD": "Doctor of Osteopathic Medicine, Doctor of Philosophy", DDS: "Doctor of Dental Surgery", DMD: "Doctor of Medicine in Dentistry",
  PhD: "Doctor of Philosophy", MS: "Master", Bach: "Bachelor of Science or Arts", Assoc: "Associate", Cert: "Certification",
  "H.S.": "High school", GED: "GED",
};
export const NYS_FPF_JOB_TITLE_LABEL: Record<string, string> = {
  DI: "Director", "DI/S": "Director/Supervisor", AD: "Assistant Director", "AD/S": "Assistant Director/Supervisor",
  MT: "Medical Technologist", "MT/S": "Medical Technologist/Supervisor", MLT: "Medical Laboratory Technician", CT: "Cytotechnologist",
  "CT/S": "Cytotechnologist/Supervisor", HT: "Histotechnician", RT: "Respiratory Therapist", "RT/S": "Respiratory Therapist/Supervisor",
  RTT: "Respiratory Therapy Technician", PF: "Perfusionist", S: "Supervisor", PATH: "Pathologist", "PATH/S": "Pathologist/Supervisor",
  MD: "Doctor of Medicine", DO: "Doctor of Osteopathic Medicine", "MD/S": "Doctor of Medicine/Supervisor",
  "DO/S": "Doctor of Osteopathic Medicine/Supervisor", "Ph.D": "Technical Specialist", "Ph.D/S": "Technical Specialist/Supervisor",
  PathA: "Pathology Assistant", PA: "Physician Assistant", RN: "Registered Nurse", LPN: "Licensed Practical Nurse",
  DDS: "Doctor of Dental Surgery", DMD: "Doctor of Medicine in Dentistry", "DDS/S": "Doctor of Dental Surgery/Supervisor",
  "DMD/S": "Doctor of Medicine in Dentistry/Supervisor", CONS: "Consultant", QSM: "Quality Systems Manager",
  "QA-SR": "Quality Assurance, supervisory review of QC data", AM: "Administrative Manager/Director",
};
export const NYS_FPF_HOURS_LABEL: Record<string, string> = { FT: "Full time", PT: "Part time", PD: "Per diem" };
export const NYS_FPF_LICENSE_TYPE_LABEL: Record<string, string> = {
  CQ: "Certificate of Qualification", MD: "Doctor of Medicine", DO: "Doctor of Osteopathic Medicine", DDS: "Doctor of Dental Surgery",
  DMD: "Doctor of Medicine in Dentistry", PA: "Physician Assistant", PathA: "Pathology Assistant", CLT: "Clinical Laboratory Technologist",
  CCLT: "Certified Clinical Laboratory Technician", CT: "Cytotechnologist", CHT: "Certified Histological Technician",
  RT: "Respiratory Therapist", RTT: "Respiratory Therapy Technician", PF: "Perfusionist", RN: "Registered Nurse",
  LPN: "Licensed Practical Nurse", "CLT-L": "Limited CLT", "CCLT-L": "Limited CCLT", "CT-L": "Limited CT", "CHT-L": "Limited CHT",
  "CLT-HICO": "Restricted CLT, histocompatibility", "CLT-MDMD": "Restricted CLT, molecular diagnosis only",
  "CLT-MDNR": "Restricted CLT, molecular diagnosis not restricted", "CLT-CYTO": "Restricted CLT, cytogenetics",
  "CLT-CEIM": "Restricted CLT, flow cytometry/cellular immunology", "CLT-SCPR": "Restricted CLT, stem cell process",
};

/** The six shift columns of the form (K to P): weekday Day, Evening, Night, then weekend Day, Evening, Night. */
export const NYS_FPF_SHIFTS = ["shift_wd_day", "shift_wd_evening", "shift_wd_night", "shift_we_day", "shift_we_evening", "shift_we_night"] as const;
export type NysFpfShift = (typeof NYS_FPF_SHIFTS)[number];
export const NYS_FPF_SHIFT_LABEL: Record<NysFpfShift, string> = {
  shift_wd_day: "Weekday day", shift_wd_evening: "Weekday evening", shift_wd_night: "Weekday night",
  shift_we_day: "Weekend day", shift_we_evening: "Weekend evening", shift_we_night: "Weekend night",
};

/** The CLIA roles that make the supervisory default Y. */
export const NYS_FPF_SUPERVISORY_ROLES = ["LD", "TS", "GS", "TC"] as const;

/** Text limits: the form's cells are narrow, and a long entry is a mistake more often than not. */
export const NYS_FPF_TEXT_LIMITS = { major: 60, department: 60, nys_license_number: 40 } as const;

/** What the lab enters for one person. Null is "not entered"; for supervisory and department it means "use the default". */
export interface NysFpfValues {
  degree: string | null;
  major: string | null;
  degree_year: number | null;
  education_location: string | null;
  years_experience: string | null;
  fpf_job_title: string | null;
  supervisory: string | null;
  department: string | null;
  shift_wd_day: 0 | 1;
  shift_wd_evening: 0 | 1;
  shift_wd_night: 0 | 1;
  shift_we_day: 0 | 1;
  shift_we_evening: 0 | 1;
  shift_we_night: 0 | 1;
  employment_hours: string | null;
  nys_license_type: string | null;
  nys_license_number: string | null;
}

export const NYS_FPF_FIELDS = [
  "degree", "major", "degree_year", "education_location", "years_experience", "fpf_job_title", "supervisory", "department",
  ...NYS_FPF_SHIFTS, "employment_hours", "nys_license_type", "nys_license_number",
] as const;

export const emptyNysFpfValues = (): NysFpfValues => ({
  degree: null, major: null, degree_year: null, education_location: null, years_experience: null, fpf_job_title: null, supervisory: null,
  department: null, shift_wd_day: 0, shift_wd_evening: 0, shift_wd_night: 0, shift_we_day: 0, shift_we_evening: 0, shift_we_night: 0,
  employment_hours: null, nys_license_type: null, nys_license_number: null,
});

const CODE_LISTS: Record<string, readonly string[]> = {
  degree: NYS_FPF_DEGREES,
  education_location: NYS_FPF_EDUCATION_LOCATIONS,
  years_experience: NYS_FPF_YEARS_EXPERIENCE,
  fpf_job_title: NYS_FPF_JOB_TITLES,
  supervisory: NYS_FPF_SUPERVISORY,
  employment_hours: NYS_FPF_HOURS,
  nys_license_type: NYS_FPF_LICENSE_TYPES,
};

/** What the screen and the errors call each field. */
export const NYS_FPF_FIELD_LABEL: Record<string, string> = {
  degree: "Degree", major: "Major", degree_year: "Year", education_location: "F/D", years_experience: "Years experience",
  fpf_job_title: "Job title", supervisory: "Supervisory functions", department: "Department", employment_hours: "Hours",
  nys_license_type: "License type", nys_license_number: "ID number or CQ code", ...NYS_FPF_SHIFT_LABEL,
};

/** Text as it goes on the form: control characters and runs of spaces become one space, ends trimmed. */
export const cleanFpfText = (v: unknown): string => String(v ?? "").replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();

const blank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

export type NysFpfClean = { ok: true; value: NysFpfValues } | { ok: false; error: string; code: string; field: string };

/**
 * Checks one person's entries as a whole. Coded values must be on NYS's list (400 BAD_CODE, naming the field); the year is a
 * 4-digit number (BAD_YEAR); text is cleaned and held to its limit (TEXT_TOO_LONG); a shift is ticked or not (BAD_SHIFT).
 * Blank means not entered. Years experience 1 to 6 may come as a number.
 */
export function cleanNysFpf(input: Record<string, unknown>): NysFpfClean {
  const out = emptyNysFpfValues();
  for (const [field, list] of Object.entries(CODE_LISTS)) {
    const raw = input[field];
    if (blank(raw)) continue;
    const v = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : null;
    if (v === null || !list.includes(v)) {
      return { ok: false, code: "BAD_CODE", field, error: `${NYS_FPF_FIELD_LABEL[field]} must be one of New York's codes: ${list.join(", ")}.` };
    }
    (out as any)[field] = v;
  }
  if (!blank(input.degree_year)) {
    const y = String(input.degree_year).trim();
    if (!/^\d{4}$/.test(y) || Number(y) < 1900 || Number(y) > 2100) {
      return { ok: false, code: "BAD_YEAR", field: "degree_year", error: "The year must be a 4-digit year, for example 2008." };
    }
    out.degree_year = Number(y);
  }
  for (const field of ["major", "department", "nys_license_number"] as const) {
    if (blank(input[field])) continue;
    if (typeof input[field] !== "string" && typeof input[field] !== "number") {
      return { ok: false, code: "BAD_TEXT", field, error: `${NYS_FPF_FIELD_LABEL[field]} must be text.` };
    }
    const t = cleanFpfText(input[field]);
    const max = NYS_FPF_TEXT_LIMITS[field];
    if (t.length > max) return { ok: false, code: "TEXT_TOO_LONG", field, error: `${NYS_FPF_FIELD_LABEL[field]} must be ${max} characters or fewer.` };
    out[field] = t || null;
  }
  for (const s of NYS_FPF_SHIFTS) {
    const raw = input[s];
    if (raw === undefined || raw === null || raw === false || raw === 0 || raw === "0") continue;
    if (raw === true || raw === 1 || raw === "1") { out[s] = 1; continue; }
    return { ok: false, code: "BAD_SHIFT", field: s, error: `${NYS_FPF_SHIFT_LABEL[s]} is either ticked or not.` };
  }
  return { ok: true, value: out };
}

/** Y when the person holds an LD, TS, GS or TC CLIA role in VeritaStaff, else N. */
export function fpfSupervisoryDefault(cliaRoles: Iterable<string>): "Y" | "N" {
  for (const r of cliaRoles) if ((NYS_FPF_SUPERVISORY_ROLES as readonly string[]).includes(String(r))) return "Y";
  return "N";
}

/** The VeritaMap categories of the person's assigned analyzers, once each, in alphabetical order, joined with "/". */
export function fpfDepartmentDefault(categories: Iterable<string | null | undefined>): string {
  const set = new Set<string>();
  for (const c of categories) { const t = cleanFpfText(c); if (t) set.add(t); }
  return Array.from(set).sort((a, b) => a.localeCompare(b)).join("/");
}

/** Where a value on the form came from: the lab's entry, VeritaStaff's default, the NYS certificates tab, or nothing. */
export type NysFpfSource = "entered" | "default" | "cq" | "none";

export interface NysFpfEffective {
  supervisory: "Y" | "N";
  supervisory_source: "entered" | "default";
  department: string;
  department_source: NysFpfSource;
  nys_license_number: string;
  license_number_source: NysFpfSource;
  nys_license_type: string;
  license_type_source: NysFpfSource;
}

/**
 * What the form shows for the defaulted columns. A stored value always wins. With no license number stored, the person's
 * unexpired certificate of qualification number from the NYS certificates tab is used, and the license type then reads CQ
 * unless one is stored.
 */
export function fpfEffective(stored: Pick<NysFpfValues, "supervisory" | "department" | "nys_license_number" | "nys_license_type"> | null,
  defaults: { supervisory: "Y" | "N"; department: string; cqNumber: string | null }): NysFpfEffective {
  const sup = stored?.supervisory === "Y" || stored?.supervisory === "N" ? stored.supervisory : null;
  const dept = stored?.department ?? null;
  const num = stored?.nys_license_number ?? null;
  const type = stored?.nys_license_type ?? null;
  const fromCq = !num && !!defaults.cqNumber;
  return {
    supervisory: sup ?? defaults.supervisory,
    supervisory_source: sup ? "entered" : "default",
    department: dept ?? defaults.department,
    department_source: dept ? "entered" : defaults.department ? "default" : "none",
    nys_license_number: num ?? (fromCq ? (defaults.cqNumber as string) : ""),
    license_number_source: num ? "entered" : fromCq ? "cq" : "none",
    nys_license_type: type ?? (fromCq ? "CQ" : ""),
    license_type_source: type ? "entered" : fromCq ? "cq" : "none",
  };
}

/** 0: DI or DI/S, 1: AD or AD/S, 2: any other code, 3: no code yet. */
export function fpfOrderRank(jobTitle: string | null | undefined): number {
  if (jobTitle === "DI" || jobTitle === "DI/S") return 0;
  if (jobTitle === "AD" || jobTitle === "AD/S") return 1;
  return jobTitle ? 2 : 3;
}

/** The form's row order: directors, assistant directors, everyone else by last name, people with no job code last. */
export function orderFpfRows<T extends { last_name: string; first_name: string; id: number; fpf_job_title: string | null }>(rows: T[]): T[] {
  const key = (s: string) => cleanFpfText(s).toLocaleLowerCase();
  return [...rows].sort((a, b) =>
    fpfOrderRank(a.fpf_job_title) - fpfOrderRank(b.fpf_job_title)
    || key(a.last_name).localeCompare(key(b.last_name))
    || key(a.first_name).localeCompare(key(b.first_name))
    || a.id - b.id);
}

/** Years experience as the form's list holds it: 1 to 6 are numbers there, "<1" and ">6" are text. */
export function fpfYearsCell(v: string | null | undefined): number | string | null {
  if (!v) return null;
  return /^[1-6]$/.test(v) ? Number(v) : v;
}

/** A hire date as an Excel date serial (days from 1899-12-30), when it is a calendar day; null otherwise. */
export function fpfExcelSerial(day: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day ?? ""));
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(t);
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return Math.round((t - Date.UTC(1899, 11, 30)) / 86_400_000);
}

/** The file's name: "NYS_Facility_Personnel_Form_<lab name>_<date>.xlsx", the name reduced to letters, digits, "-" and "_". */
export function nysFpfFileName(labName: string, day: string): string {
  const safe = cleanFpfText(labName).replace(/[^A-Za-z0-9_-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 80) || "Laboratory";
  return `NYS_Facility_Personnel_Form_${safe}_${day}.xlsx`;
}
