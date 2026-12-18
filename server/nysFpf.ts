// server/nysFpf.ts
//
// New York's Facility Personnel Form in VeritaStaff (NYS CLEP PR 4, Michael 2026-12-18, Q78 = 1). A NYS CLEP laboratory files
// NYS's own workbook, "DOH 709 REV 07102018", at every biennial survey, in addition to the CMS-209 (CLEP Guide, March 2025, p.14).
// VeritaStaff already holds each person's name, title, hire date, CLIA roles and assigned analyzers; the lab enters the rest
// (degree, major, year, F/D, years of experience, NYS job title, hours, shifts, license type and number) on the "NYS personnel
// form" tab, and the download fills NYS's own file in place (server/nysFpfWorkbook.ts). The rules are in shared/nysFpf.ts.
//
// Only a lab whose primary_regime is NYS-CLEP has any of this: every route answers 404 NOT_NYS_LAB for any other lab, so a CLIA
// lab is unchanged (the gate, own-scope, audit and PHI check copy server/nysCq.ts).
//
//   GET /api/labs/:labId/nys-fpf             every active roster person, what VeritaStaff holds and the stored NYS fields, in
//                                            the form's order; a limited Staff login gets only their own row
//   PUT /api/labs/:labId/nys-fpf/:employeeId VeritaStaff edit; one audit_log row per change (veritastaff, nys_fpf)
//   GET /api/labs/:labId/nys-fpf.xlsx        the filled form; refused to a limited Staff login (403 STAFF_OWN_ONLY), because it
//                                            lists the whole lab, as POST staff/cms209 is

import type { Express } from "express";
import { logAudit } from "./audit";
import { labTimeZoneById, labToday } from "./dateLocal";
import { staffOwnScope } from "./competencySelfEntry";
import { detectPhi } from "@shared/phiPatterns";
import {
  NYS_FPF_FIELDS, NYS_FPF_FORM_NUMBER, cleanNysFpf, emptyNysFpfValues, fpfDepartmentDefault, fpfEffective, fpfSupervisoryDefault,
  nysFpfFileName, orderFpfRows, type NysFpfValues,
} from "@shared/nysFpf";
import { buildNysFpfWorkbook, type NysFpfCells } from "./nysFpfWorkbook";

interface Deps {
  sqlite: () => any;
  authMiddleware: any;
  labScopeMiddleware: any;
  requireWriteAccess: any;
  requireModuleEdit: (module: string) => any;
  hasStaffAccess: (user: any, lab?: any) => boolean;
}

const NOT_NYS = { error: "The NYS Facility Personnel Form applies to a lab whose jurisdiction is New York State (NYS CLEP).", code: "NOT_NYS_LAB" };
const STAFF_OWN = { error: "A staff login can only open their own records.", code: "STAFF_OWN_ONLY" };

/** One person as the tab and the form read them. */
export interface NysFpfPerson {
  staff_employee_id: number;
  last_name: string;
  first_name: string;
  middle_initial: string | null;
  title: string | null;
  hire_date: string | null;
  clia_roles: string[];
  default_supervisory: "Y" | "N";
  default_department: string;
  cq: { certificate_number: string; cq_type: string; expiration_date: string } | null;
  stored: (NysFpfValues & { updated_at: string | null }) | null;
  form: NysFpfValues & ReturnType<typeof fpfEffective>;
}

const storedValues = (row: any): NysFpfValues => {
  const v = emptyNysFpfValues();
  for (const f of NYS_FPF_FIELDS) (v as any)[f] = row?.[f] ?? (v as any)[f];
  for (const s of ["shift_wd_day", "shift_wd_evening", "shift_wd_night", "shift_we_day", "shift_we_evening", "shift_we_night"] as const) v[s] = row?.[s] ? 1 : 0;
  return v;
};

/**
 * The lab's active roster (status active, not terminated) as the FPF reads it, in the form's order. The tab and the download both
 * read this, so they can't disagree. onlyEmployeeId limits it to one person (a Staff login's own row; null = nobody).
 */
export function nysFpfPeople(sqlite: any, labId: number, today: string, onlyEmployeeId?: number | null): NysFpfPerson[] {
  let emps = sqlite.prepare(
    `SELECT id, last_name, first_name, middle_initial, title, hire_date FROM staff_employees
      WHERE tier2_lab_id = ? AND status = 'active' AND terminated_at IS NULL`
  ).all(labId) as any[];
  if (onlyEmployeeId !== undefined) emps = emps.filter((e) => onlyEmployeeId !== null && e.id === onlyEmployeeId);
  const rolesOf = sqlite.prepare("SELECT DISTINCT role FROM staff_roles WHERE employee_id = ? ORDER BY role");
  const categoriesOf = sqlite.prepare(
    `SELECT i.category FROM staff_employee_instruments j
       JOIN veritamap_instruments i ON j.instrument_id = i.id
       JOIN veritamap_maps m ON i.map_id = m.id
      WHERE j.employee_id = ? AND m.lab_id = ?`
  );
  const storedOf = sqlite.prepare("SELECT * FROM staff_nys_fpf WHERE staff_employee_id = ? AND lab_id = ?");
  // The person's certificate of qualification from the NYS certificates tab (PR 3): not removed, not expired on the lab's today,
  // with a number; the one expiring last.
  const cqOf = sqlite.prepare(
    `SELECT certificate_number, cq_type, expiration_date FROM nys_cq_certificates
      WHERE lab_id = ? AND staff_employee_id = ? AND removed_at IS NULL AND expiration_date >= ?
        AND certificate_number IS NOT NULL AND TRIM(certificate_number) <> ''
      ORDER BY expiration_date DESC, id DESC LIMIT 1`
  );
  const people = emps.map((e): NysFpfPerson & { id: number; fpf_job_title: string | null } => {
    const roles = (rolesOf.all(e.id) as any[]).map((r) => String(r.role));
    const defSup = fpfSupervisoryDefault(roles);
    const defDept = fpfDepartmentDefault((categoriesOf.all(e.id, labId) as any[]).map((c) => c.category));
    const row = storedOf.get(e.id, labId) as any;
    const stored = row ? storedValues(row) : null;
    const cq = (cqOf.get(labId, e.id, today) as any) ?? null;
    const eff = fpfEffective(stored, { supervisory: defSup, department: defDept, cqNumber: cq?.certificate_number ?? null });
    return {
      id: e.id,
      fpf_job_title: stored?.fpf_job_title ?? null,
      staff_employee_id: e.id,
      last_name: e.last_name ?? "",
      first_name: e.first_name ?? "",
      middle_initial: e.middle_initial ?? null,
      title: e.title ?? null,
      hire_date: e.hire_date ?? null,
      clia_roles: roles,
      default_supervisory: defSup,
      default_department: defDept,
      cq: cq ? { certificate_number: cq.certificate_number, cq_type: cq.cq_type, expiration_date: cq.expiration_date } : null,
      stored: stored ? { ...stored, updated_at: row.updated_at ?? null } : null,
      form: { ...(stored ?? emptyNysFpfValues()), ...eff },
    };
  });
  return orderFpfRows(people).map(({ id: _id, fpf_job_title: _t, ...p }) => p);
}

/** A person's row as it goes on NYS's form. */
export const fpfCells = (p: NysFpfPerson): NysFpfCells => ({
  last_name: p.last_name, first_name: p.first_name, degree: p.form.degree, major: p.form.major, degree_year: p.form.degree_year,
  education_location: p.form.education_location, years_experience: p.form.years_experience, fpf_job_title: p.form.fpf_job_title,
  department: p.form.department, supervisory: p.form.supervisory, shift_wd_day: p.form.shift_wd_day, shift_wd_evening: p.form.shift_wd_evening,
  shift_wd_night: p.form.shift_wd_night, shift_we_day: p.form.shift_we_day, shift_we_evening: p.form.shift_we_evening,
  shift_we_night: p.form.shift_we_night, employment_hours: p.form.employment_hours, hire_date: p.hire_date,
  nys_license_number: p.form.nys_license_number, nys_license_type: p.form.nys_license_type,
});

export function registerNysFpfRoutes(app: Express, deps: Deps) {
  const { sqlite, authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit, hasStaffAccess } = deps;
  const read = [authMiddleware, labScopeMiddleware];
  const edit = [authMiddleware, labScopeMiddleware, requireWriteAccess, requireModuleEdit("veritastaff")];

  const ownerOf = (req: any) => req.scope?.lab?.owner_user_id ?? req.ownerUserId ?? req.userId;
  const today = (labId: number) => labToday(labTimeZoneById(sqlite(), labId));
  /** The plan check and the NYS check every route makes first; false when it has already answered. */
  const gate = (req: any, res: any): boolean => {
    if (!hasStaffAccess(req.user, req.scope?.lab)) { res.status(403).json({ error: "VeritaStaff™ subscription required" }); return false; }
    const lab = sqlite().prepare("SELECT primary_regime FROM labs WHERE id = ?").get(req.scope.labId) as any;
    if (lab?.primary_regime !== "NYS-CLEP") { res.status(404).json(NOT_NYS); return false; }
    return true;
  };
  /** A limited Staff login's own roster row in this lab (VeritaStaff's read rule, rosterOwnIn in server/routes.ts), else null. */
  const ownScope = (req: any) =>
    staffOwnScope(sqlite(), req.userId, req.scope?.labId, "veritastaff") && staffOwnScope(sqlite(), req.userId, req.scope?.labId);
  const nameOf = (e: any) => (e ? [e.first_name, e.middle_initial ? `${e.middle_initial}.` : null, e.last_name].filter(Boolean).join(" ") : null);

  app.get("/api/labs/:labId/nys-fpf", ...read, (req: any, res: any) => {
    if (!gate(req, res)) return;
    const labId = req.scope.labId;
    const day = today(labId);
    const own = ownScope(req);
    const people = nysFpfPeople(sqlite(), labId, day, own ? own.employeeId : undefined);
    res.json({ today: day, ownOnly: !!own, formNumber: NYS_FPF_FORM_NUMBER, people });
  });

  // The filled form. Registered as its own path; it never reaches the PUT below.
  app.get("/api/labs/:labId/nys-fpf.xlsx", ...read, async (req: any, res: any) => {
    if (!gate(req, res)) return;
    if (ownScope(req)) return res.status(403).json(STAFF_OWN);
    const labId = req.scope.labId;
    const day = today(labId);
    try {
      const lab = sqlite().prepare("SELECT lab_name, clia_number FROM labs WHERE id = ?").get(labId) as any;
      const labName = String(lab?.lab_name ?? "").trim();
      const people = nysFpfPeople(sqlite(), labId, day);
      const buf = await buildNysFpfWorkbook({ labName, clia: String(lab?.clia_number ?? "").trim(), rows: people.map(fpfCells) });
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${nysFpfFileName(labName, day)}"`);
      res.setHeader("Cache-Control", "no-store");
      res.send(buf);
    } catch (err: any) {
      console.error("[nys-fpf.xlsx] error:", err?.message || err);
      res.status(500).json({ error: "Could not fill the NYS Facility Personnel Form" });
    }
  });

  app.put("/api/labs/:labId/nys-fpf/:employeeId", ...edit, (req: any, res: any) => {
    if (!gate(req, res)) return;
    const labId = req.scope.labId;
    const empId = Number(req.params.employeeId);
    const emp = Number.isInteger(empId) && empId > 0
      ? sqlite().prepare("SELECT id, first_name, last_name, middle_initial FROM staff_employees WHERE id = ? AND tier2_lab_id = ?").get(empId, labId) as any
      : null;
    if (!emp) return res.status(404).json({ error: "That person isn't on this lab's roster.", code: "EMPLOYEE_NOT_IN_LAB" });
    const beforeRow = sqlite().prepare("SELECT * FROM staff_nys_fpf WHERE staff_employee_id = ?").get(emp.id) as any;
    if (beforeRow && beforeRow.lab_id !== labId) return res.status(404).json({ error: "That person isn't on this lab's roster.", code: "EMPLOYEE_NOT_IN_LAB" });
    const before = beforeRow ? storedValues(beforeRow) : null;
    // A field left out keeps what is stored; null or "" clears it.
    const b = req.body && typeof req.body === "object" ? req.body : {};
    const merged: Record<string, unknown> = {};
    for (const f of NYS_FPF_FIELDS) merged[f] = b[f] === undefined ? (before ? (before as any)[f] : undefined) : b[f];
    const c = cleanNysFpf(merged);
    if (!c.ok) return res.status(400).json({ error: c.error, code: c.code, field: c.field });
    for (const f of ["major", "department", "nys_license_number"] as const) {
      const labels = detectPhi(c.value[f]);
      if (labels.length) return res.status(400).json({ error: "That text looks like patient information. Leave it out.", code: "PHI_REFUSED", field: f, labels });
    }
    const after = c.value;
    const changed = !before || NYS_FPF_FIELDS.some((f) => (before as any)[f] !== (after as any)[f]);
    if (!changed) return res.json({ changed: false, person: nysFpfPeople(sqlite(), labId, today(labId), emp.id)[0] ?? null });
    const now = new Date().toISOString();
    const cols = NYS_FPF_FIELDS as readonly string[];
    if (beforeRow) {
      sqlite().prepare(`UPDATE staff_nys_fpf SET ${cols.map((k) => `${k} = ?`).join(", ")}, updated_by_user_id = ?, updated_at = ? WHERE id = ?`)
        .run(...cols.map((k) => (after as any)[k]), req.userId, now, beforeRow.id);
    } else {
      sqlite().prepare(`INSERT INTO staff_nys_fpf (lab_id, staff_employee_id, ${cols.join(", ")}, updated_by_user_id, updated_at) VALUES (?, ?, ${cols.map(() => "?").join(", ")}, ?, ?)`)
        .run(labId, emp.id, ...cols.map((k) => (after as any)[k]), req.userId, now);
    }
    logAudit({
      userId: req.userId, ownerUserId: ownerOf(req), module: "veritastaff", action: before ? "update" : "create", entityType: "nys_fpf",
      entityId: emp.id, entityLabel: `NYS Facility Personnel Form, ${nameOf(emp) ?? `person ${emp.id}`}`,
      before: before ?? undefined, after: { ...after, lab_id: labId, staff_employee_id: emp.id }, ipAddress: req.ip,
    });
    res.json({ changed: true, person: nysFpfPeople(sqlite(), labId, today(labId), emp.id)[0] ?? null });
  });
}
