// shared/studyFileImport.ts
//
// VeritaCheck file import (B14c, 2026-12-01): the parts the server and the screen share. The import itself runs on the
// entry form (client/src/lib/studyImport.ts reads the file, checks every row and fills the form the way typing does);
// nothing is saved until Run Study or Save Draft. What the server keeps:
//   - each laboratory's last column mapping for an import kind (veritacheck_import_mappings), so the next file maps itself
//   - with the study, a record of each file import: the file's name, the kind, the row counts, who imported it and when
//     (studies.file_imports, one audit_log row each). The record prints on the study PDF (fileImportLine).
// The file itself is never sent or kept.

import { CAL_VER_CORRELATION_NAME } from "./studyTypeNames";

/** Every kind of import the entry form offers, one per data layout. */
export const STUDY_IMPORT_KINDS = [
  "cal_ver", "cal_ver_correlation", "method_comparison", "qualitative", "precision", "precision_nested", "lot_to_lot",
  "pt_normals", "pt_two_instrument", "pt_lot_change", "qc_range", "multi_analyte_coag", "ref_interval",
  "sensitivity", "carryover", "accuracy_bias", "linearity", "reportable_range", "manual_diff", "heparin_range",
] as const;
export type StudyImportKind = typeof STUDY_IMPORT_KINDS[number];

export const STUDY_IMPORT_KIND_LABEL: Record<StudyImportKind, string> = {
  cal_ver: "Calibration verification",
  cal_ver_correlation: CAL_VER_CORRELATION_NAME,
  method_comparison: "Correlation / Method Comparison",
  qualitative: "Qualitative or semi-quantitative agreement",
  precision: "Precision",
  precision_nested: "Precision (day, run, replicate)",
  lot_to_lot: "Reagent lot verification",
  pt_normals: "PT/INR normal patient PT",
  pt_two_instrument: "PT/INR two-instrument comparison",
  pt_lot_change: "PT/INR old lot vs new lot",
  qc_range: "QC lot verification",
  multi_analyte_coag: "Multi-analyte coag lot comparison",
  ref_interval: "Reference range verification",
  sensitivity: "Sensitivity (LoB, LoD, LoQ)",
  carryover: "Carryover",
  accuracy_bias: "Accuracy / bias",
  linearity: "Linearity",
  reportable_range: "Reportable range",
  manual_diff: "Manual differential",
  heparin_range: "Heparin therapeutic range",
};

export const isStudyImportKind = (v: unknown): v is StudyImportKind => typeof v === "string" && (STUDY_IMPORT_KINDS as readonly string[]).includes(v);

export const FILE_NAME_MAX = 200;
export const FILE_IMPORTS_PER_SAVE_MAX = 20;
export const FILE_IMPORT_ROWS_MAX = 100_000;

/** What the form sends with a save: one entry per file imported since the form was opened or last saved. */
export interface FileImportClaim {
  fileName: string;
  importKind: StudyImportKind;
  rowsRead: number;
  rowsImported: number;
  rowsLeftOut: number;
}
/** What the study keeps: the claim, and who imported it and when, from the server's own session. */
export interface FileImportRecord extends FileImportClaim {
  importedByUserId: number;
  importedByName: string;
  importedAt: string;   // ISO instant
  importedOn: string;   // the laboratory's own date, YYYY-MM-DD
}

/** A file's name as it is kept: no folders, no control characters, at most FILE_NAME_MAX characters. */
export function cleanFileName(raw: unknown): string {
  const s = String(raw ?? "").replace(/^.*[\\/]/, "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return s.slice(0, FILE_NAME_MAX);
}

const wholeCount = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= FILE_IMPORT_ROWS_MAX ? v : null);

/** The file imports a save carries, or why they are refused. Absent or an empty list is none. */
export function cleanFileImportClaims(raw: unknown): { claims: FileImportClaim[]; error?: string } {
  if (raw === undefined || raw === null) return { claims: [] };
  if (!Array.isArray(raw)) return { claims: [], error: "fileImports must be a list." };
  if (raw.length > FILE_IMPORTS_PER_SAVE_MAX) return { claims: [], error: `At most ${FILE_IMPORTS_PER_SAVE_MAX} file imports can be recorded with one save.` };
  const claims: FileImportClaim[] = [];
  for (const item of raw) {
    const r: any = item && typeof item === "object" ? item : {};
    const fileName = cleanFileName(r.fileName);
    if (!fileName) return { claims: [], error: "A file import needs the file's name." };
    if (!isStudyImportKind(r.importKind)) return { claims: [], error: "A file import names a kind VeritaCheck doesn't offer." };
    const rowsRead = wholeCount(r.rowsRead), rowsImported = wholeCount(r.rowsImported), rowsLeftOut = wholeCount(r.rowsLeftOut);
    if (rowsRead === null || rowsImported === null || rowsLeftOut === null || rowsImported + rowsLeftOut !== rowsRead) {
      return { claims: [], error: "A file import's row counts don't add up (rows imported plus rows left out must equal rows read)." };
    }
    claims.push({ fileName, importKind: r.importKind, rowsRead, rowsImported, rowsLeftOut });
  }
  return { claims };
}

/** The records kept on a study (studies.file_imports), read tolerantly: anything unreadable is left out. */
export function readFileImports(raw: unknown): FileImportRecord[] {
  let list: unknown = raw;
  if (typeof raw === "string") { try { list = JSON.parse(raw); } catch { return []; } }
  if (!Array.isArray(list)) return [];
  return list.filter((r: any) => r && typeof r === "object" && typeof r.fileName === "string" && r.fileName && isStudyImportKind(r.importKind))
    .map((r: any) => ({
      fileName: String(r.fileName), importKind: r.importKind,
      rowsRead: Number(r.rowsRead) || 0, rowsImported: Number(r.rowsImported) || 0, rowsLeftOut: Number(r.rowsLeftOut) || 0,
      importedByUserId: Number(r.importedByUserId) || 0, importedByName: String(r.importedByName ?? ""),
      importedAt: String(r.importedAt ?? ""), importedOn: String(r.importedOn ?? ""),
    }));
}

const rows = (n: number) => `${n} row${n === 1 ? "" : "s"}`;

/** One printed line: 'Imported from file "x.xlsx" (Precision: 40 rows imported, 2 left out of 42 read) by Jane Doe on 2026-12-01.' */
export function fileImportLine(r: FileImportRecord): string {
  const counts = r.rowsLeftOut > 0 ? `${rows(r.rowsImported)} imported, ${r.rowsLeftOut} left out of ${r.rowsRead} read` : `${rows(r.rowsImported)} imported`;
  const who = r.importedByName ? ` by ${r.importedByName}` : "";
  const when = r.importedOn ? ` on ${r.importedOn}` : "";
  return `Imported from file "${r.fileName}" (${STUDY_IMPORT_KIND_LABEL[r.importKind]}: ${counts})${who}${when}.`;
}

/** The lines a study prints, oldest first. */
export function fileImportLines(study: { fileImports?: unknown; file_imports?: unknown } | null | undefined): string[] {
  return readFileImports(study?.fileImports ?? study?.file_imports).map(fileImportLine);
}

// ── A laboratory's remembered mapping ─────────────────────────────────────────────────────────────────────────────
export const MAPPING_FIELDS_MAX = 40;
const MAPPING_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}(:.{1,120})?$/;

/** A mapping from a request: field key to the file's header text, both short strings. */
export function cleanImportMapping(raw: unknown): { mapping?: Record<string, string>; error?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "mapping must be an object of field to column." };
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAPPING_FIELDS_MAX) return { error: `A mapping holds at most ${MAPPING_FIELDS_MAX} columns.` };
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (!MAPPING_KEY.test(k)) return { error: "A mapping names a field VeritaCheck doesn't have." };
    if (v === null || v === undefined || v === "") continue;
    if (typeof v !== "string" || v.length > 200) return { error: "A mapped column must be the column's header text, at most 200 characters." };
    out[k] = v;
  }
  return { mapping: out };
}
