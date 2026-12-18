// server/nysCq.ts
//
// NYS certificates of qualification in VeritaStaff (NYS CLEP PR 3, Michael 2026-12-17, Q59 = 1). A New York lab records the
// certificates of qualification its people hold under 10 NYCRR Subpart 58-6: the laboratory director's (58-6.2) and each technical
// director's (58-6.4, per permit category), with the number, issue and expiration dates printed on the certificate. VeritaStaff
// shows each one's renewal deadline (60 days before expiration for a laboratory director, 45 for a technical director) and its
// status on the lab's today, and, against the permit categories the lab enters, which categories have no unexpired technical
// director certificate on file here. The rules live in shared/nysCq.ts.
//
// Only a lab whose primary_regime is NYS-CLEP has any of this: every route answers 404 NOT_NYS_LAB for any other lab, so a CLIA lab
// is unchanged.
//
// Who: anyone who reads VeritaStaff in the lab reads it; a limited Staff login reads only their own certificates and no coverage.
// Adding, changing or removing a certificate, and entering the permit categories, need edit on VeritaStaff (requireModuleEdit).
// A certificate is never deleted: removing one needs a reason and keeps the row. Every change writes one audit_log row
// (module veritastaff; entity_type nys_cq_certificate or nys_permit_categories).
//
// Not built here: renewal reminder emails. The status on screen is the reminder for now.

import type { Express } from "express";
import { logAudit } from "./audit";
import { labTimeZoneById, labToday } from "./dateLocal";
import { staffOwnScope } from "./competencySelfEntry";
import { detectPhi } from "@shared/phiPatterns";
import {
  NYS_CQ_RENEWAL_CITATION, NYS_CQ_STATUS_LABEL, NYS_CQ_TYPE_CITATION, NYS_CQ_TYPE_LABEL, NYS_LD_TRANSITION_END, NYS_LD_TRANSITION_TEXT,
  cleanNysCq, cleanPermitCategories, daysBetween, nysCategoryName, nysCqCoverage, nysCqRenewalDeadline, nysCqStatus, nysLdTransitionOpen,
  type NysCqType,
} from "@shared/nysCq";

interface Deps {
  sqlite: () => any;
  authMiddleware: any;
  labScopeMiddleware: any;
  requireWriteAccess: any;
  requireModuleEdit: (module: string) => any;
  hasStaffAccess: (user: any, lab?: any) => boolean;
}

const NOT_NYS = { error: "NYS certificates of qualification apply to a lab whose jurisdiction is New York State (NYS CLEP).", code: "NOT_NYS_LAB" };

const parseCategories = (json: unknown): string[] => {
  try { const v = JSON.parse(String(json ?? "[]")); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
};

export function registerNysCqRoutes(app: Express, deps: Deps) {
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
  const employeeIn = (labId: number, id: number) =>
    sqlite().prepare("SELECT id, first_name, last_name, middle_initial, status FROM staff_employees WHERE id = ? AND tier2_lab_id = ?").get(id, labId) as any;
  const nameOf = (e: any) => (e ? [e.first_name, e.middle_initial ? `${e.middle_initial}.` : null, e.last_name].filter(Boolean).join(" ") : null);
  const certIn = (labId: number, id: number) =>
    sqlite().prepare("SELECT * FROM nys_cq_certificates WHERE id = ? AND lab_id = ? AND removed_at IS NULL").get(id, labId) as any;
  const audit = (req: any, action: "create" | "update" | "delete", entityType: string, id: number | string, label: string, before: any, after: any) => logAudit({
    userId: req.userId, ownerUserId: ownerOf(req), module: "veritastaff", action, entityType, entityId: id, entityLabel: label,
    before: before ?? undefined, after: after == null ? undefined : { ...after, lab_id: req.scope.labId }, ipAddress: req.ip,
  });
  const phiIn = (...texts: Array<string | null>) => texts.some((t) => t && detectPhi(t).length > 0);
  const certLabel = (row: any, emp: any) => `${NYS_CQ_TYPE_LABEL[row.cq_type as NysCqType] ?? row.cq_type} CQ, ${nameOf(emp) ?? `person ${row.staff_employee_id}`}`;
  const shape = (row: any, emp: any, day: string) => {
    const type = row.cq_type as NysCqType;
    const categories = parseCategories(row.categories_json);
    const status = nysCqStatus(type, row.expiration_date, day);
    return {
      id: row.id,
      staff_employee_id: row.staff_employee_id,
      employee_name: nameOf(emp),
      employee_active: emp?.status === "active",
      cq_type: type,
      type_label: NYS_CQ_TYPE_LABEL[type],
      type_citation: NYS_CQ_TYPE_CITATION[type],
      certificate_number: row.certificate_number,
      issued_date: row.issued_date,
      expiration_date: row.expiration_date,
      categories: categories.map((key) => ({ key, name: nysCategoryName(key) })),
      notes: row.notes,
      renewal_deadline: nysCqRenewalDeadline(type, row.expiration_date),
      renewal_citation: NYS_CQ_RENEWAL_CITATION[type],
      days_to_renewal_deadline: daysBetween(day, nysCqRenewalDeadline(type, row.expiration_date)),
      days_to_expiration: daysBetween(day, row.expiration_date),
      status,
      status_label: NYS_CQ_STATUS_LABEL[status],
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  };

  // Everything the panel shows: the certificates on file (not removed), their status on the lab's today, the permit categories the
  // lab entered, which of them have no unexpired technical director certificate here, and the 58-6.2(e) transition while it runs.
  app.get("/api/labs/:labId/nys-cq", ...read, (req: any, res: any) => {
    if (!gate(req, res)) return;
    const labId = req.scope.labId;
    const day = today(labId);
    const own = ownScope(req);
    const rows = (sqlite().prepare("SELECT * FROM nys_cq_certificates WHERE lab_id = ? AND removed_at IS NULL ORDER BY expiration_date, id").all(labId) as any[])
      .filter((r) => !own || r.staff_employee_id === own.employeeId);
    const emps = new Map<number, any>();
    for (const r of rows) if (!emps.has(r.staff_employee_id)) emps.set(r.staff_employee_id, employeeIn(labId, r.staff_employee_id));
    const certificates = rows.map((r) => shape(r, emps.get(r.staff_employee_id), day));
    const lab = sqlite().prepare("SELECT nys_permit_categories FROM labs WHERE id = ?").get(labId) as any;
    const permitCategories = lab?.nys_permit_categories == null ? null : parseCategories(lab.nys_permit_categories);
    const coverage = own || permitCategories == null ? null : nysCqCoverage(permitCategories, rows.map((r) => ({
      staff_employee_id: r.staff_employee_id, cq_type: r.cq_type, expiration_date: r.expiration_date, categories: parseCategories(r.categories_json),
    })), day).map((c) => ({ ...c, holders: c.holders.map((h) => ({ ...h, employee_name: nameOf(emps.get(h.staff_employee_id)), status_label: NYS_CQ_STATUS_LABEL[h.status] })) }));
    res.json({
      today: day,
      ownOnly: !!own,
      transition: { open: nysLdTransitionOpen(day), ends: NYS_LD_TRANSITION_END, text: NYS_LD_TRANSITION_TEXT },
      permitCategories: own ? null : permitCategories,
      coverage,
      certificates,
    });
  });

  app.post("/api/labs/:labId/nys-cq/certificates", ...edit, (req: any, res: any) => {
    if (!gate(req, res)) return;
    const labId = req.scope.labId;
    const c = cleanNysCq(req.body || {});
    if (!c.ok) return res.status(400).json({ error: c.error, code: c.code });
    const emp = employeeIn(labId, c.value.staff_employee_id);
    if (!emp) return res.status(404).json({ error: "That person isn't on this lab's roster.", code: "EMPLOYEE_NOT_IN_LAB" });
    if (phiIn(c.value.notes, c.value.certificate_number)) return res.status(400).json({ error: "That text looks like patient information. Leave it out.", code: "PHI_REFUSED" });
    const now = new Date().toISOString();
    const info = sqlite().prepare(
      `INSERT INTO nys_cq_certificates (lab_id, staff_employee_id, cq_type, certificate_number, issued_date, expiration_date, categories_json, notes, created_by_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(labId, c.value.staff_employee_id, c.value.cq_type, c.value.certificate_number, c.value.issued_date, c.value.expiration_date,
      JSON.stringify(c.value.categories), c.value.notes, req.userId, now);
    const row = sqlite().prepare("SELECT * FROM nys_cq_certificates WHERE id = ?").get(info.lastInsertRowid) as any;
    audit(req, "create", "nys_cq_certificate", row.id, certLabel(row, emp), null, row);
    res.status(201).json(shape(row, emp, today(labId)));
  });

  app.put("/api/labs/:labId/nys-cq/certificates/:id", ...edit, (req: any, res: any) => {
    if (!gate(req, res)) return;
    const labId = req.scope.labId;
    const before = certIn(labId, Number(req.params.id));
    if (!before) return res.status(404).json({ error: "Certificate not found in this lab", code: "NOT_FOUND" });
    const b = req.body || {};
    const pick = (k: string, v: any) => (b[k] === undefined ? v : b[k]);
    const c = cleanNysCq({
      staff_employee_id: pick("staff_employee_id", before.staff_employee_id),
      cq_type: pick("cq_type", before.cq_type),
      certificate_number: pick("certificate_number", before.certificate_number ?? ""),
      issued_date: pick("issued_date", before.issued_date),
      expiration_date: pick("expiration_date", before.expiration_date),
      categories: pick("categories", parseCategories(before.categories_json)),
      notes: pick("notes", before.notes ?? ""),
    });
    if (!c.ok) return res.status(400).json({ error: c.error, code: c.code });
    const emp = employeeIn(labId, c.value.staff_employee_id);
    if (!emp) return res.status(404).json({ error: "That person isn't on this lab's roster.", code: "EMPLOYEE_NOT_IN_LAB" });
    if (phiIn(c.value.notes, c.value.certificate_number)) return res.status(400).json({ error: "That text looks like patient information. Leave it out.", code: "PHI_REFUSED" });
    sqlite().prepare(
      `UPDATE nys_cq_certificates SET staff_employee_id = ?, cq_type = ?, certificate_number = ?, issued_date = ?, expiration_date = ?, categories_json = ?, notes = ?,
              updated_by_user_id = ?, updated_at = ? WHERE id = ?`
    ).run(c.value.staff_employee_id, c.value.cq_type, c.value.certificate_number, c.value.issued_date, c.value.expiration_date,
      JSON.stringify(c.value.categories), c.value.notes, req.userId, new Date().toISOString(), before.id);
    const row = sqlite().prepare("SELECT * FROM nys_cq_certificates WHERE id = ?").get(before.id) as any;
    audit(req, "update", "nys_cq_certificate", row.id, certLabel(row, emp), before, row);
    res.json(shape(row, emp, today(labId)));
  });

  // Remove a certificate entered in error or no longer held here. The row stays, with who removed it, when and why.
  app.post("/api/labs/:labId/nys-cq/certificates/:id/remove", ...edit, (req: any, res: any) => {
    if (!gate(req, res)) return;
    const labId = req.scope.labId;
    const before = certIn(labId, Number(req.params.id));
    if (!before) return res.status(404).json({ error: "Certificate not found in this lab", code: "NOT_FOUND" });
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!reason) return res.status(400).json({ error: "Say why the certificate is being removed.", code: "REASON_REQUIRED" });
    if (reason.length > 500) return res.status(400).json({ error: "The reason must be 500 characters or fewer.", code: "REASON_TOO_LONG" });
    if (phiIn(reason)) return res.status(400).json({ error: "That text looks like patient information. Leave it out.", code: "PHI_REFUSED" });
    sqlite().prepare("UPDATE nys_cq_certificates SET removed_at = ?, removed_by_user_id = ?, removed_reason = ? WHERE id = ?")
      .run(new Date().toISOString(), req.userId, reason, before.id);
    const row = sqlite().prepare("SELECT * FROM nys_cq_certificates WHERE id = ?").get(before.id) as any;
    audit(req, "delete", "nys_cq_certificate", row.id, certLabel(row, employeeIn(labId, row.staff_employee_id)), before, row);
    res.json({ ok: true, id: row.id, removed_at: row.removed_at });
  });

  // The technical director categories on the lab's NYS permit, as the lab enters them. An empty list clears them (not entered).
  app.put("/api/labs/:labId/nys-cq/permit-categories", ...edit, (req: any, res: any) => {
    if (!gate(req, res)) return;
    const labId = req.scope.labId;
    const cats = cleanPermitCategories(req.body?.categories);
    if (cats == null) return res.status(400).json({ error: "Each category must be one of the 26 in 10 NYCRR 58-6.4(f).", code: "BAD_CATEGORY" });
    const before = sqlite().prepare("SELECT nys_permit_categories FROM labs WHERE id = ?").get(labId) as any;
    const stored = cats.length ? JSON.stringify(cats) : null;
    sqlite().prepare("UPDATE labs SET nys_permit_categories = ? WHERE id = ?").run(stored, labId);
    audit(req, "update", "nys_permit_categories", labId, "NYS permit categories",
      { categories: before?.nys_permit_categories == null ? null : parseCategories(before.nys_permit_categories) }, { categories: cats.length ? cats : null });
    res.json({ permitCategories: cats.length ? cats : null });
  });
}
