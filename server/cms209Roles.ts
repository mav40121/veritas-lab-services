// CMS-209 Part B: pure role-shaping helpers for the "entire lab" TC/TS concept.
// Extracted from routes.ts so they are unit-testable in isolation
// (scripts/verify-cms209-partb.mts drives these exact functions). Anything that
// touches the database (reading/writing staff_lab_specialties, loading
// employees) stays in routes.ts; only the pure transforms live here.
//
// Background: on the real CMS-209, TC (moderate) and TS (high) hold a CMS
// specialty NUMBER (1-17). A director can scope a TC/TS to a specific specialty
// (specialty_number set) or to the ENTIRE lab (all_specialties = 1). An
// entire-lab role expands, at 209 generation, to one row per specialty the lab
// performs (its director-set list). The number never gets invented: an
// entire-lab role with no lab list, or a specific role with no number, is a gap.

export interface RoleRow {
  role: string;
  specialty_number?: number | null;
  all_specialties?: number | boolean | null;
}

export interface EmployeeWithRoles {
  id?: number;
  last_name?: string;
  first_name?: string;
  roles?: RoleRow[];
}

export interface Cms209Gap {
  employeeId?: number;
  name: string;
  role: string;
  reason: string;
  // specialty: a TC/TS that prints blank (the original gap). director: a second person holding LD, left off as LD
  // because the form allows one. left_no_date: someone who left with no date on file, so the two-year rule can't place them.
  kind?: "specialty" | "director" | "left_no_date";
}

// A TC/TS role the director scoped to the ENTIRE lab. Only TC and TS carry a
// specialty number on the 209, so the flag is meaningful only for them; every
// other role returns 0. Accepts a boolean or 1 from the client payload.
export function entireLabFlag(r: any): number {
  return r && (r.role === "TC" || r.role === "TS") && (r.allSpecialties === true || r.allSpecialties === 1) ? 1 : 0;
}

// Bound to 1-17, dedupe, sort ascending. Anything outside the CMS specialty
// range is dropped rather than trusted.
export function sanitizeSpecialties(input: any): number[] {
  if (!Array.isArray(input)) return [];
  const set = new Set<number>();
  for (const v of input) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 1 && n <= 17) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

// BUG-044 (2026-10-12, Redington-Fairview): ticking TC or TS in the VeritaStaff employee form saves a placeholder row
// with no specialty, and choosing specialties adds one row per specialty without removing it. So a TC/TS with real
// specialties also carries an empty row, which read as "no specialty number assigned" and would print a blank TC/TS line
// on the 209. A specialty-less, non-entire-lab TC/TS row is a leftover placeholder when the same person holds the same
// role with a specialty number or the entire-lab flag; it is skipped. A TC/TS with ONLY the empty row is still a gap.
export function isPlaceholderRole(r: RoleRow, all: RoleRow[]): boolean {
  if (r.role !== "TC" && r.role !== "TS") return false;
  if (r.specialty_number != null || r.all_specialties === 1 || r.all_specialties === true) return false;
  return all.some((o) => o !== r && o.role === r.role && (o.specialty_number != null || o.all_specialties === 1 || o.all_specialties === true));
}

// Parking lot #98 (Michael 2026-11-22, BUG-044 follow-up): the employee form keeps that specialty-less TC/TS row so a
// ticked role stays ticked before a specialty is picked, and sends it with every save, so it was stored again each
// time. Every write of an employee's roles (create and update on both routes, and the bulk import) passes its rows
// through here: the row is dropped when the same role also carries a specialty number or the entire-lab flag, and
// kept when it is the role's only row (a TC/TS with nothing chosen yet stays a gap on the 209). Rows saved before stay
// as they are; isPlaceholderRole still skips them when read. Request shape (camelCase); a specialty number of 0 or ""
// counts as none, as the writes store `specialtyNumber || null`.
export interface RoleInput {
  role: string;
  specialtyNumber?: number | string | null;
  allSpecialties?: number | boolean | null;
}
const scopedInput = (r: RoleInput): boolean => !!r.specialtyNumber || r.allSpecialties === true || r.allSpecialties === 1;
export function withoutPlaceholderRoles<T extends RoleInput>(roles: T[]): T[] {
  if (!Array.isArray(roles)) return roles;
  return roles.filter((r) => {
    if (!r || (r.role !== "TC" && r.role !== "TS") || scopedInput(r)) return true;
    return !roles.some((o) => o !== r && !!o && o.role === r.role && scopedInput(o));
  });
}

// Turn any TC/TS role flagged all_specialties=1 into one role row per specialty
// the lab performs, so the real CMS-209 renders the whole-lab convention (one
// row per specialty, the number in both columns). Deduplicates on
// (role, specialty_number) so an entire-lab flag plus a stray explicit row
// cannot double a line. If the lab has no specialty list yet, an entire-lab
// role is preserved as a single specialty-less row so it still appears (and
// surfaces as needs-review) rather than silently vanishing.
export function expandEntireLabRoles<T extends EmployeeWithRoles>(
  employeesWithRoles: T[],
  labSpecialtyNumbers: number[],
): T[] {
  return employeesWithRoles.map((emp) => {
    const out: RoleRow[] = [];
    const seen = new Set<string>();
    const push = (role: string, sn: number | null) => {
      const key = `${role}:${sn ?? "null"}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ role, specialty_number: sn });
    };
    for (const r of emp.roles || []) {
      if (isPlaceholderRole(r, emp.roles || [])) continue; // BUG-044
      const isTcTs = r.role === "TC" || r.role === "TS";
      const entireLab = r.all_specialties === 1 || r.all_specialties === true;
      if (isTcTs && entireLab) {
        if (labSpecialtyNumbers.length > 0) {
          for (const sn of labSpecialtyNumbers) push(r.role, sn);
        } else {
          push(r.role, r.specialty_number ?? null);
        }
      } else {
        push(r.role, r.specialty_number ?? null);
      }
    }
    return { ...emp, roles: out } as T;
  });
}

// TC/TS roles that will render BLANK on the 209 because they have no specialty
// number and no usable entire-lab expansion. This is the surveyor "needs
// review" list; it never invents a specialty number.
export function cms209Gaps(
  employeesWithRoles: EmployeeWithRoles[],
  labSpecialtyNumbers: number[],
): Cms209Gap[] {
  const labHasList = labSpecialtyNumbers.length > 0;
  const gaps: Cms209Gap[] = [];
  for (const emp of employeesWithRoles) {
    for (const r of emp.roles || []) {
      if (r.role !== "TC" && r.role !== "TS") continue;
      if (isPlaceholderRole(r, emp.roles || [])) continue; // BUG-044
      const hasSpecialty = r.specialty_number != null;
      const entireLab = r.all_specialties === 1 || r.all_specialties === true;
      const name = `${emp.last_name}, ${emp.first_name}`;
      if (entireLab && !labHasList) {
        gaps.push({ employeeId: emp.id, name, role: r.role, reason: "scoped to entire lab, but the lab specialty list is empty", kind: "specialty" });
      } else if (!entireLab && !hasSpecialty) {
        gaps.push({ employeeId: emp.id, name, role: r.role, reason: "no specialty number assigned", kind: "specialty" });
      }
    }
  }
  return gaps;
}

// ---- Who is listed, and one laboratory director (2026-12-23, Michael: "make sure our 209s are filled out that way") ----
// The form's own instructions (FORM CMS-209 (09/2025), item 4): "List below all personnel with responsibilities for testing
// in the last two years." and "Only one person may be listed as the laboratory director." These helpers decide both; the
// PDF (server/pdfReport.ts cms209Model) and the readiness gaps read them, so the form and the banner never disagree.

export const CMS209_POSITIONS = ["LD", "CC", "TC", "TS", "GS", "TP", "CT_GS", "CT"] as const;
export const CMS209_LOOKBACK_MONTHS = 24;

// Order-insensitive name key for matching a free-text MD designation ("David McCormick") to a roster employee
// ("McCormick" / "David"), ignoring case and punctuation.
export function cms209NameTokens(s: string): string {
  return (s || "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
}

export interface Cms209Person extends EmployeeWithRoles {
  status?: string | null;
  terminated_at?: string | null;
}

const holdsPosition = (e: EmployeeWithRoles) => (e.roles || []).some((r) => (CMS209_POSITIONS as readonly string[]).includes(r.role));
const positionsOf = (e: EmployeeWithRoles) =>
  Array.from(new Set((e.roles || []).map((r) => r.role).filter((r) => (CMS209_POSITIONS as readonly string[]).includes(r)))).join(", ");
const nameOf = (e: EmployeeWithRoles) => `${e.last_name}, ${e.first_name}`;

// A stored termination date as the lab's own day: a bare date is that day (the Terminate dialog stores one); a moment is
// read in the lab's zone by the caller's toLabDay, never cut at its first ten characters (that is the UTC day).
export function cms209LeftOn(value: unknown, toLabDay: (instant: string) => string): string | null {
  const s = String(value ?? "").trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const day = toLabDay(s);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

// Everyone the 209 lists: active people, and people who left on or after the day two years before the lab's today.
// Someone who left with no date on file can't be placed, so they aren't listed and come back as leftNoDate for the gaps.
// Any other status (none is written today) stays off, as before.
export function cms209Listed<T extends Cms209Person>(
  employees: T[],
  labTodayIso: string,
  toLabDay: (instant: string) => string,
  addMonths: (isoDay: string, months: number) => string,
): { listed: T[]; leftNoDate: T[] } {
  const since = addMonths(labTodayIso, -CMS209_LOOKBACK_MONTHS);
  const listed: T[] = [];
  const leftNoDate: T[] = [];
  for (const e of employees) {
    const status = String(e.status ?? "active");
    if (status === "active") { listed.push(e); continue; }
    if (status !== "terminated") continue;
    const left = cms209LeftOn(e.terminated_at, toLabDay);
    if (!left) { if (holdsPosition(e)) leftNoDate.push(e); continue; }
    if (left >= since) listed.push(e);
  }
  return { listed, leftNoDate };
}

// One laboratory director. When more than one person holds LD, the designated medical director (labs.medical_director_name,
// matched by name) keeps it; else the first active holder; else the first holder. The others lose only the LD position, here
// and nowhere else (their stored roles are untouched), and are returned so the readiness banner can name them.
export function withOneDirector<T extends Cms209Person>(employees: T[], medicalDirectorName?: string | null): { employees: T[]; extraDirectors: T[] } {
  const holders = employees.filter((e) => (e.roles || []).some((r) => r.role === "LD"));
  if (holders.length <= 1) return { employees, extraDirectors: [] };
  const key = cms209NameTokens(medicalDirectorName || "");
  const keep = (key && holders.find((e) => cms209NameTokens(`${e.first_name} ${e.last_name}`) === key))
    || holders.find((e) => String(e.status ?? "active") === "active")
    || holders[0];
  const extraDirectors = holders.filter((e) => e !== keep);
  const drop = new Set<T>(extraDirectors);
  return {
    employees: employees.map((e) => (drop.has(e) ? { ...e, roles: (e.roles || []).filter((r) => r.role !== "LD") } : e)),
    extraDirectors,
  };
}

// The gaps these two rules add, beside cms209Gaps' TC/TS ones.
export function cms209RosterGaps(extraDirectors: EmployeeWithRoles[], leftNoDate: EmployeeWithRoles[]): Cms209Gap[] {
  return [
    ...extraDirectors.map((e) => ({
      employeeId: e.id, name: nameOf(e), role: "LD", kind: "director" as const,
      reason: "only one person may be listed as the laboratory director, so LD is left off this person's lines; remove LD from whoever isn't the director",
    })),
    ...leftNoDate.map((e) => ({
      employeeId: e.id, name: nameOf(e), role: positionsOf(e), kind: "left_no_date" as const,
      reason: "left the laboratory with no date on file, so the CMS 209 can't tell whether they tested here in the last two years; add the date they left",
    })),
  ];
}
