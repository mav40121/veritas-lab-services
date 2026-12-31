// server/policySignatureReport.ts
//
// LHF-7: one combined, surveyor-ready signature report per policy. Fuses the
// director sign-off (policy_signoffs) with the full attestation roster (writer
// attestations + Staff Portal signatures) into a single "director approved and
// here is everyone who signed" proof for one policy. Closes the competitive gap
// where the who-has-and-has-not-signed picture was split across two views and
// not exportable. Follows the customer-facing workbook standard in CLAUDE.md
// (About sheet first, lab identity in three layers, brand colors, protection).
//
// The pure roster join (buildSignatureReportRows) is unit-tested by
// scripts/verify-policy-signature-report.mts.
//
// BUG-188 (2026-11-27): each staff signature says how it was made (name and password, the hospital's sign-in, or, before passwords
// were asked, a typed name alone) and the start of the version hash it was made against: the server's own, or for one from before,
// the one the browser sent (shared/staffReadSign.ts).
//
// The prior system's name (2026-12-30; server/priorSystemName.ts): hidePriorName is the lab's organization setting. With it, a
// PolicyStat signature or carried-over record reads "the prior system" in every row and sentence; any other source reads as before.
import { BEFORE_PASSWORDS, HASH_FROM_BROWSER, TYPED_NAME_ONLY, shortHash } from "../shared/staffReadSign";
import { hidesPriorSystemName, shownPriorSystem } from "../shared/policyCarriedOver";
import { aboutRowHeight } from "./excelAboutRow";

export interface SignatureRosterRow {
  name: string;
  detail: string;      // email (writer) or title (staff)
  kind: string;        // "Writer attestation" | "Staff sign (kiosk)"
  assignedAt: string;  // yyyy-mm-dd or ""
  signedAt: string;    // yyyy-mm-dd or ""
  status: string;      // "Signed" | "Pending"
  how: string;         // how a staff signature was made (BUG-188), else ""
  hash: string;        // the start of the version hash it was made against, else ""
  note: string;        // e.g. "Signed an earlier version" for stale writer attestations
}

const ymd = (s: string | null | undefined): string => {
  if (!s) return "";
  const str = String(s);
  // Accept ISO or "yyyy-mm-dd ..." forms; take the date portion.
  const m = str.match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : str.slice(0, 10);
};

export function buildSignatureReportRows(input: {
  attestations: Array<{ assignee_name?: string | null; assignee_email?: string | null; assigned_at?: string | null; completed_at?: string | null; is_stale_version?: boolean }>;
  staffSignatures: Array<{ signer_name?: string | null; signer_title?: string | null; signed_at?: string | null; how?: string | null; hash_from?: string | null; signed_document_hash?: string | null; signed_together?: number | null }>;
  // Signed in the prior system (server/policyPriorSignature.ts). Its own kind, so it never reads as a signature in VeritaAssure.
  priorSignatures?: Array<{ source_system: string; source_name: string; source_credentials?: string | null; source_version: string; signed_on: string; version_id?: number | null; staff_employee_id?: number | null }>;
  hidePriorName?: boolean;
}): SignatureRosterRow[] {
  const rows: SignatureRosterRow[] = [];
  for (const a of input.attestations || []) {
    const signed = !!a.completed_at;
    rows.push({
      name: a.assignee_name || "(unknown)",
      detail: a.assignee_email || "",
      kind: "Writer attestation",
      assignedAt: ymd(a.assigned_at),
      signedAt: signed ? ymd(a.completed_at) : "",
      status: signed ? "Signed" : "Pending",
      how: "",
      hash: "",
      note: signed && a.is_stale_version ? "Signed an earlier version" : "",
    });
  }
  for (const s of input.staffSignatures || []) {
    // A signature from before has no how recorded (hash_from "browser"): it stays signed, and says how it was made (mock 3, Q3).
    const before = s.hash_from === "browser";
    const together = Number(s.signed_together || 0) > 1 ? `, one of ${s.signed_together} signed together` : "";
    rows.push({
      name: s.signer_name || "(staff member)",
      detail: s.signer_title || "",
      kind: "Staff sign (kiosk)",
      assignedAt: "",
      signedAt: ymd(s.signed_at),
      status: "Signed",
      how: s.hash_from == null ? "" : before ? `${TYPED_NAME_ONLY} (${BEFORE_PASSWORDS.toLowerCase()})` : `${s.how || ""}${together}`,
      hash: s.hash_from == null ? "" : before ? HASH_FROM_BROWSER : shortHash(s.signed_document_hash),
      note: "",
    });
  }
  for (const p of input.priorSignatures || []) {
    const whoNote = p.staff_employee_id == null ? " Not on the active roster." : "";
    const hidden = hidesPriorSystemName(p.source_system, input.hidePriorName);
    rows.push({
      name: p.source_name,
      detail: p.source_credentials || "",
      kind: `Carried over from ${shownPriorSystem(p.source_system, input.hidePriorName)}`,
      assignedAt: "",
      signedAt: ymd(p.signed_on),
      status: "Signed",
      how: "",
      hash: "",
      note: hidden
        ? `Signed version ${p.source_version} in the prior system, not in VeritaAssure.${whoNote}`
        : `Signed version ${p.source_version} in ${p.source_system}, the prior system, not in VeritaAssure.${whoNote}`,
    });
  }
  // Pending first (that is what a surveyor and a director chase), then signed,
  // each block alphabetical by name.
  rows.sort((a, b) => {
    if (a.status !== b.status) return a.status === "Pending" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return rows;
}

export function signatureReportSummary(rows: SignatureRosterRow[]): { total: number; signed: number; pending: number; writers: number; staff: number; carried: number } {
  const writers = rows.filter((r) => r.kind.startsWith("Writer"));
  const carried = rows.filter((r) => r.kind.startsWith("Carried over")).length;
  return {
    total: rows.length,
    signed: rows.filter((r) => r.status === "Signed").length,
    pending: rows.filter((r) => r.status === "Pending").length,
    writers: writers.length,
    staff: rows.length - writers.length - carried,
    carried,
  };
}

export async function generatePolicySignatureReportExcel(
  data: {
    doc: { title: string; policy_number?: string | null; status?: string | null };
    versionNumber: string | number | null;
    // The current version's SHA-256, as the server holds it (BUG-188).
    versionHash?: string | null;
    effectiveDate: string | null;
    signoffs: Array<{ user_name?: string | null; action?: string | null; step_name?: string | null; signed_at?: string | null; comment?: string | null }>;
    attestations: any[];
    staffSignatures: any[];
    roster?: Array<{ name: string; title: string | null; has_login: boolean; status: string; signed_at: string | null; version_label: string | null; how: string | null; method?: string | null; assigned?: boolean; groups?: string[] }>;
    priorSignatures?: Array<{ source_system: string; source_name: string; source_credentials?: string | null; source_version: string; signed_on: string; version_id?: number | null; staff_employee_id?: number | null }>;
    // How each lab group stands on this document (server/policyReadSign.ts documentAudience), when any group has people in it.
    rosterGroups?: Array<{ name: string; total: number; signed: number; assigned: boolean }>;
    // History carried over from the lab's prior system (server/veritadcBulkLoad.ts), when there is any.
    carried?: { source_system: string; source_version: string | null; effective_date: string | null; last_approval_or_review: string | null; is_current_version: boolean } | null;
    // The lab's organization hides a PolicyStat record's prior system name (server/priorSystemName.ts).
    hidePriorName?: boolean;
  },
  identity: { labName: string; cliaNumber: string },
): Promise<Buffer> {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "Veritas Lab Services";
  wb.created = new Date();

  const teal = "FF01696F", tealLight = "FFE6F2F2", accent = "FF0A3A3D", ink = "FF28251D", alt = "FFEBF3F8";
  const labName = identity.labName || "Laboratory";
  const cliaNumber = identity.cliaNumber || "Not on file";
  const exportPwd = process.env.EXCEL_PROTECT_PASSWORD || "veritaassure-export";

  // ── About sheet (sheet 1) ──
  const about = wb.addWorksheet("About");
  about.getColumn(1).width = 110;
  const t = about.getCell("A1");
  t.value = "VeritaDC Policy Signature Report";
  t.font = { name: "Calibri", bold: true, size: 14, color: { argb: "FFFFFFFF" } };
  t.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } };
  t.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  about.getRow(1).height = 30;
  const idc = about.getCell("A2");
  idc.value = `Prepared for: ${labName}    CLIA: ${cliaNumber}`;
  idc.font = { name: "Calibri", bold: true, size: 11, color: { argb: accent } };
  idc.fill = { type: "pattern", pattern: "solid", fgColor: { argb: tealLight } };
  idc.alignment = { vertical: "top", horizontal: "left", wrapText: true, indent: 1 };
  about.getRow(2).height = 24;
  let r = 3;
  const section = (text: string) => {
    const c = about.getCell(`A${r}`);
    c.value = text;
    c.font = { name: "Calibri", bold: true, size: 12, color: { argb: accent } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: tealLight } };
    c.alignment = { vertical: "top", horizontal: "left", wrapText: true, indent: 1 };
    about.getRow(r).height = 22; r += 1;
  };
  const body = (text: string) => {
    const c = about.getCell(`A${r}`);
    c.value = text;
    c.font = { name: "Calibri", size: 11, color: { argb: ink } };
    c.alignment = { vertical: "top", horizontal: "left", wrapText: true, indent: 1 };
    about.getRow(r).height = aboutRowHeight(text, 2); r += 1;
  };
  const blank = () => { about.getRow(r).height = 8; r += 1; };
  section("About this report");
  body(`This report is the combined signature record for a single policy: ${data.doc.title}${data.doc.policy_number ? ` (${data.doc.policy_number})` : ""}. It shows the director or designee approval and the full roster of everyone assigned to attest, who has signed, who is still pending, and the bench staff who read and signed at the kiosk. It is a point-in-time proof a surveyor can review in one place.`);
  blank();
  section("How to read it");
  if (data.priorSignatures?.length) body(`Some signatures on this report were made in ${hidesPriorSystemName(data.priorSignatures[0].source_system, data.hidePriorName) ? "the lab's prior system" : `${data.priorSignatures[0].source_system}, the lab's prior system`}, before it moved to VeritaAssure. They are marked Carried over, with the date and version from that system's report. There is no typed name or file hash behind them here.`);
  body("How signed says how each staff signature was made: name and password, the hospital's sign-in, or, for one made before passwords were asked, a typed name alone. Those stay signed. Version hash is the start of the document's fingerprint the signature was made against: the server's own, or for one made before, the one the browser sent.");
  body("The Director Approval block lists each approval sign-off on the current version. The Signature Roster lists every assigned writer attestation and every staff signature, pending first so open items are obvious. 'Signed an earlier version' flags a signature captured before the current version, which usually needs a fresh attestation. The Everyone on the Roster sheet lists every active person on the VeritaStaff roster, including people nobody assigned this document to, with the date each one signed the current version or a plain Not signed, whether they are assigned it, and their lab groups. The By Group sheet shows how many in each group have signed.");
  blank();
  section("Disclaimer");
  body("This is a snapshot, not the authoritative record. The live VeritaAssure record is audit-grade. The laboratory director or designee is responsible for resolving any pending signature and for keeping the underlying data current.");
  blank();
  section("Questions");
  body("Questions about this report: info@veritaslabservices.com.");
  await about.protect(exportPwd, {
    selectLockedCells: false, selectUnlockedCells: false, formatCells: false,
    formatColumns: false, formatRows: false, insertRows: false, insertColumns: false,
    insertHyperlinks: false, deleteRows: false, deleteColumns: false,
    sort: false, autoFilter: false, pivotTables: false,
  });

  // ── Signature Report sheet ──
  const sheet = wb.addWorksheet("Signature Report", {
    headerFooter: {
      oddHeader: `&R${labName}    CLIA: ${cliaNumber}`,
      oddFooter: `&L${labName}    CLIA: ${cliaNumber}`,
    },
  });
  sheet.getColumn(1).width = 30; sheet.getColumn(2).width = 34; sheet.getColumn(3).width = 20;
  sheet.getColumn(4).width = 14; sheet.getColumn(5).width = 14; sheet.getColumn(6).width = 12; sheet.getColumn(7).width = 34;
  sheet.getColumn(8).width = 18; sheet.getColumn(9).width = 26;

  const rows = buildSignatureReportRows({ attestations: data.attestations, staffSignatures: data.staffSignatures, priorSignatures: data.priorSignatures, hidePriorName: data.hidePriorName });
  const sum = signatureReportSummary(rows);

  const label = (row: number, k: string, v: string) => {
    const a = sheet.getCell(`A${row}`); a.value = k; a.font = { name: "Calibri", bold: true, color: { argb: accent } };
    const b = sheet.getCell(`B${row}`); b.value = v; b.font = { name: "Calibri", color: { argb: ink } };
  };
  sheet.getCell("A1").value = "Policy Signature Report";
  sheet.getCell("A1").font = { name: "Calibri", bold: true, size: 13, color: { argb: "FFFFFFFF" } };
  sheet.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } };
  sheet.getRow(1).height = 24;
  label(2, "Policy", `${data.doc.title}${data.doc.policy_number ? ` (${data.doc.policy_number})` : ""}`);
  label(3, "Current version", data.versionNumber != null ? String(data.versionNumber) : "n/a");
  label(4, "Effective date", ymd(data.effectiveDate) || "n/a");
  label(5, "Status", data.doc.status || "n/a");
  label(6, "Signed", `${sum.signed} of ${sum.total} (${sum.pending} pending)`);
  if (data.versionHash) label(7, "Version hash", `${shortHash(data.versionHash, 4)} (server)`);

  let rr = data.versionHash ? 9 : 8;
  const hdrBar = (text: string) => {
    const c = sheet.getCell(`A${rr}`); c.value = text;
    c.font = { name: "Calibri", bold: true, color: { argb: accent } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: tealLight } };
    sheet.getRow(rr).height = 20; rr += 1;
  };
  hdrBar("Director approval");
  if (data.carried) {
    // These people signed in the prior system. The report says so instead of reading as if nobody approved it.
    const c = data.carried;
    const when = [c.effective_date ? `effective ${ymd(c.effective_date)}` : "", c.last_approval_or_review ? `last approval or review ${ymd(c.last_approval_or_review)}` : ""].filter(Boolean).join(", ");
    const what = c.source_version ? `Version ${c.source_version}` : "This document";
    const where = hidesPriorSystemName(c.source_system, data.hidePriorName) ? "the prior system" : `${c.source_system}, the prior system`;
    sheet.getCell(`A${rr}`).value = `${what} was approved and reviewed in ${where}, not in VeritaAssure®${when ? ` (${when})` : ""}. The signature face page on this document's VeritaDC™ record shows who signed and when.`;
    sheet.getCell(`A${rr}`).font = { name: "Calibri", italic: true, color: { argb: ink } };
    sheet.getCell(`A${rr}`).alignment = { wrapText: true, vertical: "top" };
    sheet.mergeCells(`A${rr}:I${rr}`);
    sheet.getRow(rr).height = 34;
    rr += 1;
  }
  if (!data.signoffs || data.signoffs.length === 0) {
    if (!data.carried) {
      sheet.getCell(`A${rr}`).value = "No director sign-off recorded on the current version.";
      sheet.getCell(`A${rr}`).font = { name: "Calibri", italic: true, color: { argb: "FF7A7974" } };
      rr += 1;
    }
  } else {
    const sh = sheet.getRow(rr); sh.values = ["Approver", "Action", "Step", "Date"];
    sh.font = { name: "Calibri", bold: true, color: { argb: "FFFFFFFF" } };
    sh.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } }; rr += 1;
    for (const s of data.signoffs) {
      const row = sheet.getRow(rr);
      row.values = [s.user_name || "", s.action || "", s.step_name || "", ymd(s.signed_at)];
      rr += 1;
    }
  }
  rr += 1;

  hdrBar(`Signature roster (${sum.writers} writer attestations, ${sum.staff} staff signatures${sum.carried ? `, ${sum.carried} carried over from the prior system` : ""})`);
  const head = sheet.getRow(rr);
  head.values = ["Name", "Email / Title", "Type", "Assigned", "Signed", "Status", "How signed", "Version hash", "Note"];
  head.font = { name: "Calibri", bold: true, color: { argb: "FFFFFFFF" } };
  head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } };
  head.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  const headRowNum = rr;
  rr += 1;
  let band = false;
  for (const row of rows) {
    const x = sheet.getRow(rr);
    x.values = [row.name, row.detail, row.kind, row.assignedAt, row.signedAt, row.status, row.how, row.hash, row.note];
    if (band) x.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: alt } }; });
    const statusCell = x.getCell(6);
    statusCell.font = { name: "Calibri", bold: true, color: { argb: row.status === "Signed" ? "FF437A22" : "FF964219" } };
    band = !band; rr += 1;
  }
  if (rows.length === 0) {
    sheet.getCell(`A${rr}`).value = "No attestations assigned and no staff signatures on file.";
    sheet.getCell(`A${rr}`).font = { name: "Calibri", italic: true, color: { argb: "FF7A7974" } };
    rr += 1;
  } else {
    sheet.autoFilter = { from: { row: headRowNum, column: 1 }, to: { row: headRowNum, column: 9 } };
  }

  // ── Everyone on the roster (2026-11-04, Q161; CAP GEN.75400 evidence: a roster with dates of participation) ──
  if (data.roster) {
    const rosterSheet = wb.addWorksheet("Everyone on the Roster", {
      headerFooter: { oddHeader: `&R${labName}    CLIA: ${cliaNumber}`, oddFooter: `&L${labName}    CLIA: ${cliaNumber}` },
      views: [{ state: "frozen", xSplit: 1, ySplit: 1 }],
    });
    const widths = [30, 30, 12, 24, 14, 10, 14, 12, 34];
    widths.forEach((w, i) => { rosterSheet.getColumn(i + 1).width = w; });
    const head2 = rosterSheet.getRow(1);
    head2.values = ["Name", "Title", "Login", "Status", "Signed", "Version", "How signed", "Assigned", "Groups"];
    head2.height = 20;
    head2.eachCell((c) => {
      c.font = { name: "Calibri", bold: true, size: 11, color: { argb: "FFFFFFFF" } };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } };
      c.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    });
    const STATUS_TEXT: Record<string, string> = { signed: "Signed", older_version: "Signed an earlier version", not_signed: "Not signed" };
    data.roster.forEach((p, i) => {
      const row = rosterSheet.getRow(i + 2);
      row.values = [p.name, p.title || "", p.has_login ? "Yes" : "No", STATUS_TEXT[p.status] || p.status, ymd(p.signed_at), p.version_label || "", p.method ? `${p.how}: ${p.method}` : p.how || "", p.assigned ? "Yes" : "No", (p.groups || []).join(", ")];
      row.eachCell({ includeEmpty: true }, (c) => {
        c.font = { name: "Calibri", size: 10, color: { argb: ink } };
        c.alignment = { vertical: "middle", wrapText: true };
        c.border = { top: { style: "thin", color: { argb: "FFD0D0D0" } }, bottom: { style: "thin", color: { argb: "FFD0D0D0" } }, left: { style: "thin", color: { argb: "FFD0D0D0" } }, right: { style: "thin", color: { argb: "FFD0D0D0" } } };
        if (i % 2) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: alt } };
      });
      row.getCell(4).font = { name: "Calibri", size: 10, bold: true, color: { argb: p.status === "signed" ? "FF437A22" : "FF964219" } };
    });
    rosterSheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 9 } };
  }

  // ── By group (Step D): how each lab group stands on this document ──
  if (data.rosterGroups?.length) {
    const groupSheet = wb.addWorksheet("By Group", {
      headerFooter: { oddHeader: `&R${labName}    CLIA: ${cliaNumber}`, oddFooter: `&L${labName}    CLIA: ${cliaNumber}` },
      views: [{ state: "frozen", xSplit: 1, ySplit: 1 }],
    });
    [34, 12, 10, 12, 12].forEach((w, i) => { groupSheet.getColumn(i + 1).width = w; });
    const head3 = groupSheet.getRow(1);
    head3.values = ["Group", "Assigned", "People", "Signed", "Not signed"];
    head3.height = 20;
    head3.eachCell((c) => {
      c.font = { name: "Calibri", bold: true, size: 11, color: { argb: "FFFFFFFF" } };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } };
      c.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    });
    data.rosterGroups.forEach((g, i) => {
      const row = groupSheet.getRow(i + 2);
      row.values = [g.name, g.assigned ? "Yes" : "No", g.total, g.signed, g.total - g.signed];
      row.eachCell({ includeEmpty: true }, (c) => {
        c.font = { name: "Calibri", size: 10, color: { argb: ink } };
        c.alignment = { vertical: "middle", wrapText: true };
        c.border = { top: { style: "thin", color: { argb: "FFD0D0D0" } }, bottom: { style: "thin", color: { argb: "FFD0D0D0" } }, left: { style: "thin", color: { argb: "FFD0D0D0" } }, right: { style: "thin", color: { argb: "FFD0D0D0" } } };
        if (i % 2) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: alt } };
      });
    });
    groupSheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 5 } };
  }

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}
