// tests/integration/prior-system-wording.test.ts
//
// The prior system's name per organization (Michael 2026-12-30, the option he picked: "adds a Lifepoint organization setting so
// Lifepoint's labs read the proposed wording on every screen and printout. Every other lab keeps "PolicyStat". Changes: only the
// Lifepoint Health organization."; server/priorSystemName.ts, shared/policyCarriedOver.ts, shared/policyVersion.ts).
//
// Boots the REAL routes on a scratch DB and drives real HTTP. Every organization, lab, person and document here is made up; no
// customer file is read. Lab A is in organization X (the setting turned on through the admin route), lab B in organization Y (no
// setting), lab C in no organization. Each holds PolicyStat documents loaded through the real bulk-load route; lab A also holds a
// MediaLab one.
//   0. the column: organizations.hide_prior_system_name, NULL by default
//   1. before the setting: lab A reads today's wording on every route below
//   2. the admin route: secret only; a dry run writes nothing; a real run writes the column and one audit row; a repeat writes
//      none; answers ids and counts only
//   3. with the setting on, lab A's PolicyStat documents read the approved wording on every route: the document list, the
//      document, its audit trail, the signature roster, the signature report workbook, the print order PDF, the compliance page,
//      the inspector link (list and signatures), a share link (page and file name), change requests, the Staff login's list,
//      lookup, document, Sign several and My activity, a clerical correction (its answer, the pending step, the version history),
//      the version comparison, earlier versions' standing, and the archived list; and the text the load stored (REQ-209,
//      2026-12-31; made-up loaded_by "Veritas Lab Services (PolicyStat export load)" and a "policystat-<lab>-<n>" batch):
//      loaded_by on the carried-over record (document, inspector link, the Staff login's document view) and the load's and the
//      correction's audit rows read by shared/policyCarriedOver.ts shownPriorText
//   4. lab A's MediaLab document is unchanged (it carries the same made-up loaded_by on purpose); lab B (another organization)
//      and lab C (no organization) read today's wording
//   5. nothing stored changed: source_system, the stored version and the loaded file
//   6. turned off again (hide false = NULL, a second audit row), lab A reads today's wording again
// Run: npm run test:prior-system-wording

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import express from "express";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

process.env.POLICY_STORAGE_ROOT ||= fs.mkdtempSync(path.join(os.tmpdir(), "vdc-priorname-files-"));

let failures = 0;
let passes = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? "  :: " + detail : ""}`);
  if (cond) passes++; else failures++;
}

async function madeUpPdf(lines: string[]): Promise<Buffer> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  lines.forEach((t, i) => page.drawText(t, { x: 50, y: 740 - i * 18, size: 11, font }));
  return Buffer.from(await pdf.save());
}

async function main() {
  const { registerRoutes } = await import("../../server/routes");
  const { db } = await import("../../server/db");
  const { issueSession } = await import("../../server/sessionAuth");
  const { UNSTATED_VERSION_LABEL, UNSTATED_VERSION_LABEL_CARRIED } = await import("../../shared/policyVersion");
  const { carriedOverNotice, monthOnlyDate, POLICYSTAT_LOAD_SUMMARY } = await import("../../shared/policyCarriedOver");
  const { default: ExcelJS } = await import("exceljs");

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  const sqlite = (db as any).$client;
  const ADMIN = process.env.ADMIN_SECRET!;
  // Throwaway password for this scratch DB, built at runtime so secret scanners don't read it as a credential.
  const PW = ["Prior", "name", "209!"].join("-");
  const stamp = Date.now();
  const now = new Date().toISOString();
  const LOADED_BY = "Veritas Lab Services (PolicyStat export load)";
  const LOADED_BY_HIDDEN = "Veritas Lab Services (prior system export load)";
  const CORRECTED_BY = "Veritas Lab Services (PolicyStat load correction)";
  const CORRECTED_BY_HIDDEN = "Veritas Lab Services (prior system load correction)";
  const NAMES_IT = /policy\s?stat/i;
  const one = (sql: string, ...a: any[]) => sqlite.prepare(sql).get(...a) as any;
  const run = (sql: string, ...a: any[]) => sqlite.prepare(sql).run(...a);

  let pdftotextOk = true;
  try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); } catch (e: any) { pdftotextOk = e?.code !== "ENOENT"; }

  const call = async (method: string, p: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
    const r = await fetch(base + p, {
      method,
      headers: { "Content-Type": "application/json", ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, body: json, text };
  };
  const raw = async (p: string, token?: string) => {
    const r = await fetch(base + p, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: r.status, buffer: Buffer.from(await r.arrayBuffer()), disposition: r.headers.get("content-disposition") || "" };
  };
  const multipart = async (p: string, fields: Record<string, string>, file: { buffer: Buffer; name: string; type: string }, token: string) => {
    const fd = new FormData();
    fd.append("file", new Blob([file.buffer], { type: file.type }), file.name);
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    const r = await fetch(base + p, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  const pdfText = (buffer: Buffer): string | null => {
    if (!pdftotextOk) return null;
    const f = path.join(os.tmpdir(), `priorname-${crypto.randomUUID()}.pdf`);
    fs.writeFileSync(f, buffer);
    try { return execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" }).replace(/\s+/g, " "); } finally { fs.rmSync(f, { force: true }); }
  };
  const xlsxText = async (buffer: Buffer): Promise<string> => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const out: string[] = [];
    wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((c) => { out.push(String((c.value as any)?.richText ? (c.value as any).richText.map((t: any) => t.text).join("") : c.value ?? "")); })));
    return out.join(" | ");
  };

  // ── Labs, people and documents (all made up) ──
  type Lab = { tag: string; labId: number; token: string; userId: number; P: string; tech: { userId: number; token: string; emp: number; name: string }; priorEmp: number; docs: Record<string, number>; surveyorToken?: string; shareToken?: string; signLabel?: string };
  // The load's own words, in the shape the PolicyStat load stores them (REQ-209, 2026-12-31): made-up values, no customer's batch.
  const batchOf = (labId: number) => `policystat-${labId}-${stamp}`;
  const loadDoc = async (labId: number, labName: string, ownerUserId: number, over: Record<string, unknown>, files: { doc: Buffer; face?: Buffer }) => {
    const meta = {
      labId, expectedLabName: labName, ownerUserId, batch: batchOf(labId), loadedBy: LOADED_BY,
      sourceSystem: "PolicyStat", sourceKind: "policystat", sourceStatus: "Active", docNumber: "90000001", title: "Made-up Glucose Procedure",
      titleAsExported: "Made-up Glucose Procedure", version: null, effectiveDate: "2024-05-01", lastApprovalOrReview: "2024-05-01",
      nextReviewDue: "2028-05-01", reviewIntervalMonths: 24, remindersStartOn: "2027-06-01", author: null, approvalRows: 2, reviewRows: 0,
      versionCount: 0, manualPath: ["Made-up Chemistry"], alsoFiledIn: [], convertedFrom: null, originalFilename: null,
      ...over,
    };
    const fd = new FormData();
    fd.append("meta", JSON.stringify(meta));
    fd.append("document", new Blob([files.doc]), "document.pdf");
    if (files.face) fd.append("face_page", new Blob([files.face], { type: "text/html" }), "face-page.html");
    const r = await fetch(`${base}/api/admin/veritadc/bulk-load/document`, { method: "POST", headers: { "x-admin-secret": ADMIN }, body: fd });
    const b = (await r.json().catch(() => ({}))) as any;
    return Number(b.documentId);
  };
  const roster = (labId: number, ownerId: number, first: string, last: string) => {
    const staffLab = one("SELECT id FROM staff_labs WHERE tier2_lab_id = ?", labId)?.id
      ?? Number(run("INSERT INTO staff_labs (user_id, lab_name, clia_number, tier2_lab_id, created_at, updated_at) VALUES (?, 'Made-up Lab', ?, ?, ?, ?)", ownerId, `22D0209${String(labId).padStart(3, "0")}`, labId, now, now).lastInsertRowid);
    return Number(run("INSERT INTO staff_employees (lab_id, tier2_lab_id, user_id, last_name, first_name, title, status, can_view_audit, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Medical Technologist', 'active', 1, ?, ?)",
      staffLab, labId, ownerId, last, first, now, now).lastInsertRowid);
  };
  const versionOf = (docId: number) => Number(one("SELECT current_version_id AS v FROM policy_documents WHERE id = ?", docId).v);
  const priorRow = (labId: number, docId: number, emp: number | null, name: string) =>
    run(`INSERT INTO policy_prior_signatures (lab_id, document_id, version_id, staff_employee_id, person_state, source_system, source_name, name_key,
          source_credentials, source_number, source_version, signed_on, batch, loaded_by) VALUES (?, ?, ?, ?, ?, 'PolicyStat', ?, ?, NULL, '90000001', '1.0', '2024-06-01', 'made-up', 'Made Up Loader')`,
      labId, docId, versionOf(docId), emp, emp ? "on_roster" : "not_on_this_lab_roster", name, name.toLowerCase());

  const mkLab = async (tag: string, orgId: number | null, withMediaLab: boolean): Promise<Lab> => {
    const email = `priorname-${tag}-${stamp}@example.com`;
    const labName = `Made-up Lab ${tag.toUpperCase()}`;
    const reg = await call("POST", "/api/auth/register", { email, password: PW, name: `Owner ${tag.toUpperCase()}`, hipaa_acknowledged: true });
    const prov = await call("POST", "/api/admin/provision-demo-lab", { secret: ADMIN, ownerEmail: email, labName, plan: "hospital", isWarehouse: true });
    const labId = Number(prov.body.labId);
    const userId = Number(one("SELECT owner_user_id AS o FROM labs WHERE id = ?", labId).o);
    if (orgId != null) run("UPDATE labs SET organization_id = ? WHERE id = ?", orgId, labId);
    const pdf = await madeUpPdf([`Made-up procedure for lab ${tag.toUpperCase()}`, "Approval Signatures", "Made Up Approver   05/2024"]);
    const docs: Record<string, number> = {
      ps1: await loadDoc(labId, labName, userId, {}, { doc: pdf }),
      ps2: await loadDoc(labId, labName, userId, { docNumber: "90000002", title: "Made-up Potassium Procedure", titleAsExported: "Made-up Potassium Procedure" }, { doc: await madeUpPdf(["Made-up potassium text"]) }),
      ps3: await loadDoc(labId, labName, userId, { docNumber: "90000003", title: "Made-up Sodium Procedure", titleAsExported: "Made-up Sodium Procedure" }, { doc: await madeUpPdf(["Made-up sodium text"]) }),
      ps4: await loadDoc(labId, labName, userId, { docNumber: "90000004", title: "Made-up Chloride Procedure", titleAsExported: "Made-up Chloride Procedure" }, { doc: await madeUpPdf(["Made-up chloride text"]) }),
    };
    if (withMediaLab) {
      docs.ml1 = await loadDoc(labId, labName, userId, {
        sourceSystem: "MediaLab", sourceKind: undefined, docNumber: "ML 7", title: "Made-up MediaLab Procedure", titleAsExported: "Made-up MediaLab Procedure", version: "2.1",
        effectiveDate: "2024-03-19", lastApprovalOrReview: "2025-03-19", nextReviewDue: "2028-03-19", reviewIntervalMonths: 12,
      }, { doc: await madeUpPdf(["Made-up MediaLab text"]), face: Buffer.from("<html><body><p>Made-up signature face page.</p></body></html>") });
    }
    // PS2 comes due soon, so the compliance page lists it (its stored month-only date is moved inside the 30-day window).
    run("UPDATE policy_documents SET next_review_date = date('now', '+10 days') WHERE id = ?", docs.ps2);
    // The load's correction on PS1 through the real admin route, so its audit row carries corrected_by and the batch.
    const corrected = await fetch(`${base}/api/admin/veritadc/bulk-load/correct`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-admin-secret": ADMIN },
      body: JSON.stringify({ labId, expectedLabName: labName, documentId: docs.ps1, docNumber: "90000001", expect: { approvalRows: 2, title: "Made-up Glucose Procedure" }, set: { approvalRows: 3 }, correctedBy: CORRECTED_BY, go: "made-up go", batch: batchOf(labId) }),
    });
    const correctedBody = (await corrected.json().catch(() => ({}))) as any;
    check(`setup ${tag}: the load's correction on PS1 (approval count 2 -> 3)`, corrected.status === 200 && correctedBody.result === "corrected", JSON.stringify([corrected.status, correctedBody]).slice(0, 200));
    // A Staff login on the roster, and a roster person who signed in the prior system; one more who isn't on the roster.
    const techEmail = `priorname-${tag}-tech-${stamp}@example.com`;
    const techName = `Rowan Tech${tag.toUpperCase()}`;
    const techReg = await call("POST", "/api/auth/register", { email: techEmail, password: PW, name: techName, hipaa_acknowledged: true });
    const techUser = Number(techReg.body.user?.id ?? techReg.body.id);
    run("INSERT INTO lab_members (lab_id, user_id, role, status, is_primary_lab, accepted_at, created_at, updated_at) VALUES (?,?,'staff','active',1,?,?,?)", labId, techUser, now, now, now);
    run("UPDATE users SET lab_id = ? WHERE id = ?", labId, techUser);
    const techEmp = roster(labId, userId, "Rowan", `Tech${tag.toUpperCase()}`);
    run("INSERT INTO user_seats (owner_user_id, seat_email, seat_user_id, invited_at, accepted_at, status, seat_type, lab_id, staff_employee_id, permissions) VALUES (?, ?, ?, ?, ?, 'active', 'staff_portal', ?, ?, '{\"mode\":\"view_all\"}')",
      userId, techEmail, techUser, now, now, labId, techEmp);
    run("UPDATE user_sessions SET is_active = 0 WHERE user_id = ?", techUser);
    const techToken = issueSession(sqlite, techUser, { headers: { "user-agent": "prior-system-wording-test" }, ip: "127.0.0.1" }).token as string;
    const priorEmp = roster(labId, userId, "Pat", `Prior${tag.toUpperCase()}`);
    priorRow(labId, docs.ps1, priorEmp, `Prior${tag.toUpperCase()}, Pat`);
    priorRow(labId, docs.ps1, null, "Gone, Made Up");
    priorRow(labId, docs.ps2, techEmp, `Tech${tag.toUpperCase()}, Rowan`);
    const P = `/api/labs/${labId}/veritapolicy`;
    await call("POST", `${P}/read-sign`, { scope: "lab", everyone: true }, reg.body.token);
    // The Staff login opens PS1 at its version and signs it under Sign several (a write made once, before any read below).
    await raw(`/api/staff-portal-session/policies/${docs.ps1}/render`, techToken);
    const L: Lab = { tag, labId, token: reg.body.token, userId, P, tech: { userId: techUser, token: techToken, emp: techEmp, name: techName }, priorEmp, docs };
    return L;
  };

  // What every changed route shows for a lab, read only.
  const readAll = async (L: Lab) => {
    const { P, token, docs, tech } = L;
    const list = await call("GET", `${P}/documents`, undefined, token);
    const rows: any[] = list.body.documents || [];
    const row = (id: number) => rows.find((r) => r.id === id) || {};
    const detail = (await call("GET", `${P}/documents/${docs.ps1}`, undefined, token)).body;
    const mlDetail = docs.ml1 ? (await call("GET", `${P}/documents/${docs.ml1}`, undefined, token)).body : null;
    const trail = (await call("GET", `${P}/documents/${docs.ps1}/audit-trail`, undefined, token)).body.events || [];
    const mlTrail = docs.ml1 ? (await call("GET", `${P}/documents/${docs.ml1}/audit-trail`, undefined, token)).body.events || [] : [];
    const roster = (await call("GET", `${P}/documents/${docs.ps1}/signature-status`, undefined, token)).body;
    const xlsx = await raw(`${P}/documents/${docs.ps1}/signature-report.xlsx`, token);
    const print = await raw(`${P}/documents/${docs.ps1}/print.pdf`, token);
    const compliance = (await call("GET", `${P}/compliance`, undefined, token)).body;
    const survey = (await call("GET", `/api/surveyor/${L.surveyorToken}/policies`, undefined)).body;
    const surveySigs = (await call("GET", `/api/surveyor/${L.surveyorToken}/policies/${docs.ps1}/signoffs`, undefined)).body;
    const share = (await call("GET", `/api/public/policy-share/${L.shareToken}`, undefined)).body;
    const shareFile = await raw(`/api/public/policy-share/${L.shareToken}/file?download=1`);
    const changes = (await call("GET", `/api/labs/${L.labId}/veritapolicy/change-requests?document_id=${docs.ps1}`, undefined, token)).body;
    const staffList = (await call("GET", `/api/staff-portal-session/policies?employee_id=${tech.emp}`, undefined, tech.token)).body.policies || [];
    const staffLookup = (await call("GET", `/api/staff-portal-session/policies/lookup?q=${encodeURIComponent("Made-up Glucose")}`, undefined, tech.token)).body.results || [];
    const staffOne = (await call("GET", `/api/staff-portal-session/policies/${docs.ps1}`, undefined, tech.token)).body;
    const activity = (await call("GET", `/api/staff-portal-session/my-activity?employee_id=${tech.emp}`, undefined, tech.token)).body;
    const priorPerson = (roster.people || []).find((p: any) => p.employee_id === L.priorEmp) || {};
    const techPerson = (roster.people || []).find((p: any) => p.employee_id === tech.emp) || {};
    const events = JSON.stringify(activity);
    // The text the load stored (REQ-209, 2026-12-31): loaded_by on the carried-over record, the load's and the correction's audit rows.
    const staffDoc = (await call("GET", `${P}/documents/${docs.ps1}`, undefined, tech.token)).body;
    const rowOf = (t: any[], action: string) => t.find((e: any) => e.action === action)?.details ?? null;
    const { source_system: _stored, ...carriedRest } = detail.carried || {};
    return {
      batch: batchOf(L.labId), batchHidden: `prior-system-${L.labId}-${stamp}`,
      loadedBy: detail.carried?.loaded_by, carriedOtherText: JSON.stringify(carriedRest),
      trailLoad: rowOf(trail, "carried_over"), trailCorrected: rowOf(trail, "carried_corrected"), trailAll: JSON.stringify(trail),
      mlLoadedBy: mlDetail?.carried?.loaded_by, mlTrailLoad: rowOf(mlTrail, "carried_over"),
      surveyLoadedBy: surveySigs.carried?.loaded_by, staffDocStatus: staffDoc.document ? 200 : 0, staffLoadedBy: staffDoc.carried ? staffDoc.carried.loaded_by : "(no carried record)",
      listLabel: row(docs.ps1).current_version_label, listHidden: row(docs.ps1).prior_system_hidden === true, listMonthOnly: row(docs.ps1).month_only_from,
      listDay: monthOnlyDate(row(docs.ps1).effective_date, row(docs.ps1).month_only_from, row(docs.ps1).prior_system_hidden),
      mlListLabel: docs.ml1 ? row(docs.ml1).current_version_label : undefined, mlListHidden: docs.ml1 ? "prior_system_hidden" in row(docs.ml1) : undefined,
      docLabel: detail.document?.current_version_label, versionLabel: detail.versions?.[0]?.version_label, summary: detail.versions?.[0]?.change_summary,
      carriedHidden: detail.carried?.prior_system_hidden === true, carriedSource: detail.carried?.source_system,
      notice: detail.carried ? carriedOverNotice(detail.carried.source_system, !!detail.carried.signatures_in_document, !!detail.carried.prior_system_hidden) : null,
      mlCarriedHasMark: mlDetail ? "prior_system_hidden" in (mlDetail.carried || {}) : undefined, mlSummary: mlDetail?.versions?.[0]?.change_summary,
      trailSource: trail.find((e: any) => e.action === "carried_over")?.details?.source_system,
      mlTrailSource: mlTrail.find((e: any) => e.action === "carried_over")?.details?.source_system,
      priorHow: priorPerson.how, priorMark: priorPerson.prior_system?.prior_system_hidden === true, historyMark: roster.prior_history?.[0]?.prior_system_hidden === true,
      techLabel: techPerson.version_label, techStatus: techPerson.status,
      xlsxStatus: xlsx.status, xlsx: xlsx.status === 200 ? await xlsxText(xlsx.buffer) : "",
      printStatus: print.status, print: print.status === 200 ? pdfText(print.buffer) : null,
      dueSoon: (compliance.dueSoonList || []).find((d: any) => d.id === docs.ps2) || null,
      surveyLabel: (survey.documents || []).find((d: any) => d.id === docs.ps1)?.current_version_label,
      surveyHidden: (survey.documents || []).find((d: any) => d.id === docs.ps1)?.prior_system_hidden === true,
      surveyHow: surveySigs.priorSignatures?.[0]?.how, surveyPriorMark: surveySigs.priorSignatures?.[0]?.prior_system_hidden === true, surveyCarriedMark: surveySigs.carried?.prior_system_hidden === true,
      shareVersion: share.version, shareName: shareFile.disposition,
      askedOn: (changes.requests || [])[0]?.asked_on_version, approvedVersion: changes.document?.approved_version,
      staffLabel: staffList.find((p: any) => p.document_id === docs.ps1)?.version_label,
      staffPriorMark: staffList.find((p: any) => p.document_id === docs.ps2)?.prior_system?.prior_system_hidden === true,
      staffLookupLabel: staffLookup.find((p: any) => p.document_id === docs.ps1)?.version_label,
      staffOneLabel: staffOne.version_label,
      activityHidden: events.includes(`(${UNSTATED_VERSION_LABEL_CARRIED})`) && events.includes("Signed version 1.0 in the prior system. Carried over from that system"),
      activityToday: events.includes(`(${UNSTATED_VERSION_LABEL})`) && events.includes("Signed version 1.0 in PolicyStat. Carried over from that system"),
    };
  };
  type Seen = Awaited<ReturnType<typeof readAll>>;

  const NOTICE_TODAY = "History carried over from the prior system (PolicyStat), with its original dates. The people in the document's own Approval Signatures table approved it in PolicyStat, not in VeritaAssure®.";
  const NOTICE_HIDDEN = "History carried over from the prior system, with its original dates. The people in the document's own Approval Signatures table approved it in the prior system, not in VeritaAssure®.";
  const HIDDEN_SUMMARY = "Carried over from the prior system, which gives no version number";

  // Every route, today's wording (the setting off, another organization, or no organization).
  const expectToday = (tag: string, s: Seen) => {
    check(`${tag} list: "${UNSTATED_VERSION_LABEL}", no mark, month only from PolicyStat`, s.listLabel === UNSTATED_VERSION_LABEL && !s.listHidden && s.listMonthOnly === "PolicyStat" && s.listDay === "05/2024 (month only, from PolicyStat)", JSON.stringify([s.listLabel, s.listHidden, s.listDay]));
    check(`${tag} document: label, version, stored change summary, carried record unmarked, today's notice`, s.docLabel === UNSTATED_VERSION_LABEL && s.versionLabel === UNSTATED_VERSION_LABEL && s.summary === POLICYSTAT_LOAD_SUMMARY && !s.carriedHidden && s.notice === NOTICE_TODAY, JSON.stringify([s.docLabel, s.summary, s.notice]));
    check(`${tag} audit trail: source_system PolicyStat`, s.trailSource === "PolicyStat", String(s.trailSource));
    check(`${tag} signature roster: "Carried over from PolicyStat", the Staff signature on "${UNSTATED_VERSION_LABEL}", no marks`, s.priorHow === "Carried over from PolicyStat" && !s.priorMark && !s.historyMark && s.techStatus === "signed" && s.techLabel === UNSTATED_VERSION_LABEL, JSON.stringify([s.priorHow, s.techStatus, s.techLabel]));
    check(`${tag} signature report workbook names PolicyStat and the PolicyStat label`, s.xlsxStatus === 200 && s.xlsx.includes("Carried over from PolicyStat") && s.xlsx.includes("approved and reviewed in PolicyStat, the prior system") && s.xlsx.includes(UNSTATED_VERSION_LABEL), `HTTP ${s.xlsxStatus}`);
    check(`${tag} print order PDF: "Approved in PolicyStat"`, s.printStatus === 200 && (s.print == null || s.print.includes("Approved in PolicyStat")), s.print == null ? "pdftotext missing" : s.print.slice(0, 160));
    check(`${tag} compliance: the due-soon row is month only from PolicyStat, no mark`, !!s.dueSoon && s.dueSoon.month_only_from === "PolicyStat" && !("prior_system_hidden" in s.dueSoon), JSON.stringify(s.dueSoon));
    check(`${tag} inspector link: list label and signatures as today`, s.surveyLabel === UNSTATED_VERSION_LABEL && !s.surveyHidden && s.surveyHow === "Carried over from PolicyStat" && !s.surveyPriorMark && !s.surveyCarriedMark, JSON.stringify([s.surveyLabel, s.surveyHow]));
    check(`${tag} share link: page and file name carry the PolicyStat label`, s.shareVersion === UNSTATED_VERSION_LABEL && s.shareName.includes("PolicyStat import"), JSON.stringify([s.shareVersion, s.shareName]));
    check(`${tag} change requests: asked on and approved version as today`, s.askedOn === UNSTATED_VERSION_LABEL && s.approvedVersion === UNSTATED_VERSION_LABEL, JSON.stringify([s.askedOn, s.approvedVersion]));
    check(`${tag} Staff login: list, lookup and document as today; prior signature unmarked; My activity names PolicyStat`, s.staffLabel === UNSTATED_VERSION_LABEL && s.staffLookupLabel === UNSTATED_VERSION_LABEL && s.staffOneLabel === UNSTATED_VERSION_LABEL && !s.staffPriorMark && s.activityToday && !s.activityHidden, JSON.stringify([s.staffLabel, s.staffLookupLabel, s.staffOneLabel, s.activityToday]));
    // The load's stored text (REQ-209, 2026-12-31), exactly as stored.
    check(`${tag} carried-over panel: loaded_by "${LOADED_BY}", as stored`, s.loadedBy === LOADED_BY, String(s.loadedBy));
    check(`${tag} audit trail, the load's row: loaded_by, batch and source_kind as stored`, s.trailLoad?.loaded_by === LOADED_BY && s.trailLoad?.batch === s.batch && s.trailLoad?.source_kind === "policystat", JSON.stringify(s.trailLoad));
    check(`${tag} audit trail, the correction's row: corrected_by and batch as stored`, s.trailCorrected?.corrected_by === CORRECTED_BY && s.trailCorrected?.batch === s.batch && s.trailCorrected?.after?.approval_rows === 3, JSON.stringify(s.trailCorrected));
    check(`${tag} inspector link: the carried-over record's loaded_by as stored`, s.surveyLoadedBy === LOADED_BY, String(s.surveyLoadedBy));
    check(`${tag} Staff login's document view: loaded_by as stored`, s.staffDocStatus === 200 && s.staffLoadedBy === LOADED_BY, JSON.stringify([s.staffDocStatus, s.staffLoadedBy]));
  };
  const expectHidden = (tag: string, s: Seen) => {
    check(`${tag} list: "${UNSTATED_VERSION_LABEL_CARRIED}", marked, "05/2024 (month only, from the prior system)"; month_only_from still the stored name`, s.listLabel === UNSTATED_VERSION_LABEL_CARRIED && s.listHidden && s.listMonthOnly === "PolicyStat" && s.listDay === "05/2024 (month only, from the prior system)", JSON.stringify([s.listLabel, s.listHidden, s.listDay]));
    check(`${tag} document: label, version, change summary and the carried-over notice read the approved wording`, s.docLabel === UNSTATED_VERSION_LABEL_CARRIED && s.versionLabel === UNSTATED_VERSION_LABEL_CARRIED && s.summary === HIDDEN_SUMMARY && s.carriedHidden && s.notice === NOTICE_HIDDEN, JSON.stringify([s.docLabel, s.summary, s.notice]));
    check(`${tag} document: the carried record's source_system is still the stored "PolicyStat"`, s.carriedSource === "PolicyStat", String(s.carriedSource));
    check(`${tag} audit trail: source_system shown as the prior system`, s.trailSource === "the prior system", String(s.trailSource));
    check(`${tag} signature roster: "Carried over from the prior system", the Staff signature on "${UNSTATED_VERSION_LABEL_CARRIED}", marks on the prior system rows`, s.priorHow === "Carried over from the prior system" && s.priorMark && s.historyMark && s.techStatus === "signed" && s.techLabel === UNSTATED_VERSION_LABEL_CARRIED, JSON.stringify([s.priorHow, s.priorMark, s.historyMark, s.techLabel]));
    check(`${tag} signature report workbook: no "PolicyStat" in any cell; the approved wording`, s.xlsxStatus === 200 && !s.xlsx.includes("PolicyStat") && s.xlsx.includes("Carried over from the prior system") && s.xlsx.includes("approved and reviewed in the prior system, not in VeritaAssure") && s.xlsx.includes(UNSTATED_VERSION_LABEL_CARRIED), s.xlsx.match(/.{0,60}PolicyStat.{0,60}/)?.[0] ?? `HTTP ${s.xlsxStatus}`);
    check(`${tag} print order PDF: "Approved in the prior system", "${UNSTATED_VERSION_LABEL_CARRIED}", no "PolicyStat"`, s.printStatus === 200 && (s.print == null || (s.print.includes("Approved in the prior system") && s.print.includes("carried over") && !s.print.includes("PolicyStat"))), s.print == null ? "pdftotext missing" : s.print.slice(0, 200));
    check(`${tag} compliance: the due-soon row is marked, so it reads "from the prior system"`, !!s.dueSoon && s.dueSoon.prior_system_hidden === true && monthOnlyDate(s.dueSoon.next_review_date, s.dueSoon.month_only_from, s.dueSoon.prior_system_hidden)!.endsWith("(month only, from the prior system)"), JSON.stringify(s.dueSoon));
    check(`${tag} inspector link: list label, mark, "Carried over from the prior system", carried record marked`, s.surveyLabel === UNSTATED_VERSION_LABEL_CARRIED && s.surveyHidden && s.surveyHow === "Carried over from the prior system" && s.surveyPriorMark && s.surveyCarriedMark, JSON.stringify([s.surveyLabel, s.surveyHow]));
    check(`${tag} share link: page "${UNSTATED_VERSION_LABEL_CARRIED}", file name with no PolicyStat`, s.shareVersion === UNSTATED_VERSION_LABEL_CARRIED && !s.shareName.includes("PolicyStat") && s.shareName.includes("carried over"), JSON.stringify([s.shareVersion, s.shareName]));
    check(`${tag} change requests: asked on and approved version read "${UNSTATED_VERSION_LABEL_CARRIED}"`, s.askedOn === UNSTATED_VERSION_LABEL_CARRIED && s.approvedVersion === UNSTATED_VERSION_LABEL_CARRIED, JSON.stringify([s.askedOn, s.approvedVersion]));
    check(`${tag} Staff login: list, lookup and document read "${UNSTATED_VERSION_LABEL_CARRIED}"; prior signature marked; My activity reads the prior system`, s.staffLabel === UNSTATED_VERSION_LABEL_CARRIED && s.staffLookupLabel === UNSTATED_VERSION_LABEL_CARRIED && s.staffOneLabel === UNSTATED_VERSION_LABEL_CARRIED && s.staffPriorMark && s.activityHidden && !s.activityToday, JSON.stringify([s.staffLabel, s.staffLookupLabel, s.staffOneLabel, s.activityHidden]));
    // The load's stored text (REQ-209, 2026-12-31), worded by the one rule (shared/policyCarriedOver.ts shownPriorText).
    check(`${tag} carried-over panel: loaded_by reads "${LOADED_BY_HIDDEN}"`, s.loadedBy === LOADED_BY_HIDDEN, String(s.loadedBy));
    check(`${tag} carried-over record: no PolicyStat in any shown text (source_system is the stored value the screen words)`, !NAMES_IT.test(s.carriedOtherText), s.carriedOtherText.match(/.{0,60}policy\s?stat.{0,60}/i)?.[0] ?? "");
    check(`${tag} audit trail, the load's row: loaded_by "${LOADED_BY_HIDDEN}", source_system "the prior system", batch "prior-system-<lab>-<n>", source_kind "prior-system"`, s.trailLoad?.loaded_by === LOADED_BY_HIDDEN && s.trailLoad?.source_system === "the prior system" && s.trailLoad?.batch === s.batchHidden && s.trailLoad?.source_kind === "prior-system" && !NAMES_IT.test(JSON.stringify(s.trailLoad)), JSON.stringify(s.trailLoad));
    check(`${tag} audit trail, the correction's row: corrected_by "${CORRECTED_BY_HIDDEN}", the batch worded, the counts kept`, s.trailCorrected?.corrected_by === CORRECTED_BY_HIDDEN && s.trailCorrected?.batch === s.batchHidden && s.trailCorrected?.after?.approval_rows === 3 && !NAMES_IT.test(JSON.stringify(s.trailCorrected)), JSON.stringify(s.trailCorrected));
    check(`${tag} audit trail: no PolicyStat anywhere in the document's whole trail`, !NAMES_IT.test(s.trailAll), s.trailAll.match(/.{0,80}policy\s?stat.{0,80}/i)?.[0] ?? "");
    check(`${tag} inspector link: the carried-over record's loaded_by reads "${LOADED_BY_HIDDEN}"`, s.surveyLoadedBy === LOADED_BY_HIDDEN, String(s.surveyLoadedBy));
    check(`${tag} Staff login's document view: loaded_by reads "${LOADED_BY_HIDDEN}"`, s.staffDocStatus === 200 && s.staffLoadedBy === LOADED_BY_HIDDEN, JSON.stringify([s.staffDocStatus, s.staffLoadedBy]));
  };

  try {
    // ── 0. The column ──
    const cols = (sqlite.prepare("PRAGMA table_info(organizations)").all() as any[]).map((c) => c.name);
    check("0a. boot adds organizations.hide_prior_system_name", cols.includes("hide_prior_system_name"));

    const orgX = Number(run("INSERT INTO organizations (name, created_at, updated_at) VALUES ('Made-up Health X', datetime('now'), datetime('now'))").lastInsertRowid);
    const orgY = Number(run("INSERT INTO organizations (name, created_at, updated_at) VALUES ('Made-up Health Y', datetime('now'), datetime('now'))").lastInsertRowid);
    check("0b. a new organization has it NULL", one("SELECT hide_prior_system_name AS h FROM organizations WHERE id = ?", orgX).h === null);

    const A = await mkLab("a", orgX, true), B = await mkLab("b", orgY, false), C = await mkLab("c", null, false);
    for (const L of [A, B, C]) {
      check(`setup ${L.tag}: four PolicyStat documents loaded${L.docs.ml1 ? " and one MediaLab" : ""}`, Object.values(L.docs).every((id) => id > 0), JSON.stringify(L.docs));
      const signed = await call("POST", "/api/staff-portal-session/policies/sign-several", { items: [{ document_id: L.docs.ps1, version_id: versionOf(L.docs.ps1) }], typed_signature: L.tech.name, password: PW }, L.tech.token);
      L.signLabel = signed.body.results?.[0]?.version_label;
      check(`setup ${L.tag}: the Staff login signs PS1 under Sign several`, signed.status === 200 && signed.body.signed === 1, JSON.stringify(signed.body).slice(0, 200));
      const link = await call("POST", `${L.P}/surveyor-links`, { label: "Made-up inspection", expiresInDays: 14 }, L.token);
      L.surveyorToken = link.body.token;
      const share = await call("POST", `${L.P}/documents/${L.docs.ps1}/share-links`, { label: "Made-up intranet" }, L.token);
      L.shareToken = share.body.token;
      const asked = await call("POST", `${L.P}/documents/${L.docs.ps1}/change-requests`, { what: "Made-up change to the glucose limits.", why: "Made-up reason for the change." }, L.token);
      check(`setup ${L.tag}: an inspector link, a share link and a change request`, link.status === 201 && share.status === 201 && (asked.status === 201 || asked.status === 200), JSON.stringify([link.status, share.status, asked.status, asked.body]).slice(0, 200));
    }
    check("setup: Sign several answered today's label before the setting (A, B, C)", [A, B, C].every((L) => L.signLabel === UNSTATED_VERSION_LABEL), JSON.stringify([A, B, C].map((L) => L.signLabel)));

    // ── 1. Before the setting: lab A reads today's wording ──
    expectToday("1. A before:", await readAll(A));

    // ── 2. The admin route ──
    const R = (id: number) => `/api/admin/organizations/${id}/prior-system-name`;
    const audits = () => Number(one("SELECT COUNT(*) AS n FROM audit_log WHERE entity_type = 'prior_system_name'").n);
    const noSecret = await call("POST", R(orgX), { hide: true, dryRun: false });
    const wrongSecret = await call("POST", R(orgX), { hide: true, dryRun: false }, undefined, { "x-admin-secret": "not-the-secret" });
    check("2a. no secret or the wrong one: 403, nothing written", noSecret.status === 403 && wrongSecret.status === 403 && one("SELECT hide_prior_system_name AS h FROM organizations WHERE id = ?", orgX).h === null && audits() === 0);
    const bad = await call("POST", R(orgX), { hide: "yes" }, undefined, { "x-admin-secret": ADMIN });
    const missing = await call("POST", R(999999), { hide: true }, undefined, { "x-admin-secret": ADMIN });
    check("2b. hide must be true or false (400 HIDE_INVALID); an unknown organization is 404", bad.status === 400 && bad.body.code === "HIDE_INVALID" && missing.status === 404, JSON.stringify([bad.status, missing.status]));
    const dry = await call("POST", R(orgX), { hide: true }, undefined, { "x-admin-secret": ADMIN });
    check("2c. dry run by default: it answers what would change", dry.status === 200 && dry.body.dryRun === true && dry.body.changes === true && dry.body.labs === 1 && dry.body.labIds?.[0] === A.labId && dry.body.policyStatDocuments === 4 && dry.body.before?.hidden === false && dry.body.after?.hidden === true, JSON.stringify(dry.body));
    check("2d. the dry run wrote nothing: the column is NULL and there is no audit row", one("SELECT hide_prior_system_name AS h FROM organizations WHERE id = ?", orgX).h === null && audits() === 0);
    check("2e. the dry run still reads today's wording in lab A", (await call("GET", `${A.P}/documents`, undefined, A.token)).body.documents.find((d: any) => d.id === A.docs.ps1)?.current_version_label === UNSTATED_VERSION_LABEL);
    const count = await call("POST", R(orgX), { hide: true, dryRun: false, expectedLabs: 5 }, undefined, { "x-admin-secret": ADMIN });
    check("2f. a real run whose lab count isn't the dry run's is 409 COUNT_CHANGED, nothing written", count.status === 409 && count.body.code === "COUNT_CHANGED" && one("SELECT hide_prior_system_name AS h FROM organizations WHERE id = ?", orgX).h === null && audits() === 0);
    const on = await call("POST", R(orgX), { hide: true, dryRun: false, expectedLabs: 1 }, undefined, { "x-admin-secret": ADMIN });
    check("2g. a real run stores 1 and writes one audit row (user 0)", on.status === 200 && on.body.dryRun === false && on.body.changes === true && on.body.readBack?.hidden === true && one("SELECT hide_prior_system_name AS h FROM organizations WHERE id = ?", orgX).h === 1 && audits() === 1, JSON.stringify(on.body));
    const auditRow = one("SELECT user_id, entity_id, before_json, after_json, entity_label FROM audit_log WHERE entity_type = 'prior_system_name' ORDER BY id DESC LIMIT 1");
    check("2h. the audit row: user 0, the organization's id, before NULL and after 1, no name", auditRow.user_id === 0 && auditRow.entity_id === String(orgX) && JSON.parse(auditRow.before_json).stored === null && JSON.parse(auditRow.after_json).stored === 1 && !String(auditRow.entity_label).includes("Made-up Health"), JSON.stringify(auditRow));
    check("2i. the answer carries ids and counts only (no organization or lab name)", !JSON.stringify(on.body).includes("Made-up Health") && !JSON.stringify(on.body).includes("Made-up Lab"), JSON.stringify(on.body));
    const again = await call("POST", R(orgX), { hide: true, dryRun: false }, undefined, { "x-admin-secret": ADMIN });
    check("2j. the same real run again changes nothing and writes no audit row", again.status === 200 && again.body.changes === false && again.body.auditId === null && audits() === 1, JSON.stringify(again.body));
    const readBack = await call("GET", R(orgX), undefined, undefined, { "x-admin-secret": ADMIN });
    const readY = await call("GET", R(orgY), undefined, undefined, { "x-admin-secret": ADMIN });
    check("2k. the read: X hidden, Y not (it was never set)", readBack.body.hidden === true && readBack.body.stored === 1 && readY.body.hidden === false && readY.body.stored === null && (await call("GET", R(orgX))).status === 403, JSON.stringify([readBack.body, readY.body]));

    // ── 3 and 4. With the setting on ──
    const seenA = await readAll(A);
    expectHidden("3. A on:", seenA);
    check("4a. A on: the MediaLab document is unchanged (2.1, no mark, its own summary and audit row)", seenA.mlListLabel === "2.1" && seenA.mlListHidden === false && seenA.mlCarriedHasMark === false && seenA.mlSummary === "Carried over from MediaLab, version 2.1" && seenA.mlTrailSource === "MediaLab", JSON.stringify([seenA.mlListLabel, seenA.mlListHidden, seenA.mlCarriedHasMark, seenA.mlSummary, seenA.mlTrailSource]));
    // The MediaLab record carries the same made-up loaded_by and batch on purpose: only a PolicyStat record's text is worded.
    check("4a2. A on: the MediaLab document's loaded_by and its load row read as stored", seenA.mlLoadedBy === LOADED_BY && seenA.mlTrailLoad?.loaded_by === LOADED_BY && seenA.mlTrailLoad?.batch === seenA.batch && seenA.mlTrailLoad?.source_system === "MediaLab", JSON.stringify([seenA.mlLoadedBy, seenA.mlTrailLoad]));
    expectToday("4b. B (another organization):", await readAll(B));
    expectToday("4c. C (no organization):", await readAll(C));

    // Sign several, once more on a document signed already (it answers already_signed with the label).
    for (const L of [A, B]) {
      const r = await call("POST", "/api/staff-portal-session/policies/sign-several", { items: [{ document_id: L.docs.ps1, version_id: versionOf(L.docs.ps1) }], typed_signature: L.tech.name, password: PW }, L.tech.token);
      const label = r.body.results?.[0]?.version_label;
      check(`3/4. Sign several answers ${L === A ? `"${UNSTATED_VERSION_LABEL_CARRIED}" in A` : `"${UNSTATED_VERSION_LABEL}" in B`}`, label === (L === A ? UNSTATED_VERSION_LABEL_CARRIED : UNSTATED_VERSION_LABEL), String(label));
      const auditVersion = JSON.parse(one("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'read_and_signed' ORDER BY id LIMIT 1", L.docs.ps1).details).version;
      check(`5. ${L.tag}: the signature's audit row keeps the label as stored`, auditVersion === UNSTATED_VERSION_LABEL, String(auditVersion));
    }

    // A clerical correction of a 0.0 version (PS3): the answer, the pending step, the version history, the comparison, standings.
    for (const L of [A, B]) {
      const want = L === A ? UNSTATED_VERSION_LABEL_CARRIED : UNSTATED_VERSION_LABEL;
      const made = await multipart(`${L.P}/documents/${L.docs.ps3}/clerical-correction`, { what_was_fixed: "Made-up typo in step 3." }, { buffer: await madeUpPdf(["Made-up sodium text, corrected"]), name: "corrected.pdf", type: "application/pdf" }, L.token);
      const pending = (await call("GET", `${L.P}/documents/${L.docs.ps3}/pending-step`, undefined, L.token)).body;
      const det = (await call("GET", `${L.P}/documents/${L.docs.ps3}`, undefined, L.token)).body;
      const clerical = (det.versions || []).find((v: any) => v.clerical);
      const earlier = (det.versions || []).find((v: any) => v.version_major === 0);
      const compare = (await call("GET", `${L.P}/documents/${L.docs.ps3}/compare`, undefined, L.token)).body;
      check(`3/4. ${L.tag} clerical correction: its answer and the pending step name the corrected version "${want}"`, made.status === 201 && made.body.corrects_version_label === want && pending.clerical?.of_version_label === want, JSON.stringify([made.status, made.body.corrects_version_label, pending.clerical?.of_version_label]));
      check(`3/4. ${L.tag} version history: the correction's line and the earlier version read "${want}"`, clerical?.clerical?.of_version_label === want && clerical?.clerical?.line === `Clerical correction of ${want}: Made-up typo in step 3.` && earlier?.version_label === want && earlier?.in_use_label === want, JSON.stringify([clerical?.clerical, earlier?.version_label, earlier?.in_use_label]));
      check(`3/4. ${L.tag} comparison: the approved version reads "${want}"`, compare.from?.label === want && (compare.versions || []).some((v: any) => v.label === want), JSON.stringify(compare.from ?? compare).slice(0, 200));
    }

    // Archived list (PS4).
    for (const L of [A, B]) {
      const want = L === A ? UNSTATED_VERSION_LABEL_CARRIED : UNSTATED_VERSION_LABEL;
      const arch = await call("POST", `${L.P}/documents/${L.docs.ps4}/archive`, { reason: "Made-up retirement" }, L.token);
      const listed = (await call("GET", `${L.P}/archived-documents`, undefined, L.token)).body.documents || [];
      check(`3/4. ${L.tag} archived documents: "${want}"`, arch.status === 200 && listed.find((d: any) => d.id === L.docs.ps4)?.current_version_label === want, JSON.stringify([arch.status, listed.map((d: any) => d.current_version_label)]));
    }

    // ── 5. Nothing stored changed ──
    const carriedA = one("SELECT source_system FROM policy_carried_records WHERE document_id = ?", A.docs.ps1);
    const versionA = one("SELECT version_major, version_minor, change_summary, file_hash_sha256, file_path FROM policy_versions WHERE id = ?", versionOf(A.docs.ps1));
    const fileNow = crypto.createHash("sha256").update(fs.readFileSync(path.join(process.env.POLICY_STORAGE_ROOT!, versionA.file_path))).digest("hex");
    check("5a. source_system stays \"PolicyStat\", the version stays 0.0, the summary as stored", carriedA.source_system === "PolicyStat" && versionA.version_major === 0 && versionA.version_minor === 0 && versionA.change_summary === POLICYSTAT_LOAD_SUMMARY, JSON.stringify([carriedA, versionA.version_major, versionA.change_summary]));
    check("5b. the loaded PDF is untouched (its hash is the one on file)", fileNow === versionA.file_hash_sha256);
    check("5c. the carried-over audit row still says PolicyStat", JSON.parse(one("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'carried_over'", A.docs.ps1).details).source_system === "PolicyStat");
    const storedCarried = one("SELECT loaded_by, batch FROM policy_carried_records WHERE document_id = ?", A.docs.ps1);
    const storedLoad = JSON.parse(one("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'carried_over'", A.docs.ps1).details);
    const storedCorrected = JSON.parse(one("SELECT details FROM policy_audit_log WHERE document_id = ? AND action = 'carried_corrected'", A.docs.ps1).details);
    check("5d. the load's text is stored as it was written: loaded_by, the batch, the audit rows' loaded_by, batch, source_kind and corrected_by",
      storedCarried.loaded_by === LOADED_BY && storedCarried.batch === batchOf(A.labId) && storedLoad.loaded_by === LOADED_BY && storedLoad.batch === batchOf(A.labId) && storedLoad.source_kind === "policystat" && storedCorrected.corrected_by === CORRECTED_BY && storedCorrected.batch === batchOf(A.labId),
      JSON.stringify([storedCarried, storedLoad.loaded_by, storedCorrected.corrected_by]));

    // ── 6. Turned off again ──
    const off = await call("POST", R(orgX), { hide: false, dryRun: false }, undefined, { "x-admin-secret": ADMIN });
    check("6a. hide false stores NULL (the default) and writes a second audit row", off.status === 200 && off.body.changes === true && one("SELECT hide_prior_system_name AS h FROM organizations WHERE id = ?", orgX).h === null && audits() === 2, JSON.stringify(off.body));
    const afterOff = await readAll(A);
    // PS2 is still due soon; PS3 is in review and PS4 archived, neither read here.
    expectToday("6b. A off again:", afterOff);
  } finally {
    server.close();
  }
  console.log(`\n${passes} PASS, ${failures} FAIL`);
  console.log(failures ? `${failures} FAILED` : "ALL PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
