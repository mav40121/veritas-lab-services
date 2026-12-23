// shared/ptApiImport.ts
//
// API (American Proficiency Institute) "AnalyteDetail" exports into VeritaPT results (Michael 2026-12-23, option 1, for
// Lifepoint Health: "preload all corrective action NCE's, all educational acknowledgements, etc. We are testing with a data
// set the labs did on paper in 2026, to see if we want to go live with this in 2027").
//
// One file is one discipline of one event for every laboratory on one API account, one row per laboratory, sample, analyte and
// reported line (a molecular panel or an identification can carry several lines for one sample and analyte, so a row is told
// apart by its whole content, never by sample and analyte alone). Every value is kept as API printed it; numbers are read from
// it only where the text is a plain number (result, mean, SDI) or a plain "low - high" range (expected result).
//
// Status. API's Performance column is the grade: Acceptable is 'pass', Unacceptable is 'fail', Not Graded is 'ungraded' with
// API's reason kept word for word in ungraded_reason_text and mapped to VeritaPT's reason list (shared/ptEvents.ts
// PT_UNGRADED_REASONS). A blank reason is "Not given by the provider". Nothing here ever turns a Not Graded row into a grade.

/** The columns of an AnalyteDetail export, as API names them. All must be present. */
export const PT_API_COLUMNS = [
  "API Cust #", "CLIA #", "Lab Name", "City", "State", "Year", "Event", "Kit", "Evaluation Date", "Discipline", "Sub-specialty",
  "Sample", "Analyte", "Result", "Expected Result", "Mean", "SDI", "Performance", "Method", "Reason Not Graded",
] as const;

export interface PtApiRow {
  /** Line in its file, 2 for the first data row. */
  line: number;
  file: string;
  api_cust: string;
  clia: string;
  lab_name: string;
  year: string;
  event: string;
  kit: string;
  /** YYYY-MM-DD. */
  evaluation_date: string;
  discipline: string;
  sub_specialty: string;
  sample: string;
  analyte: string;
  result: string;
  expected: string;
  mean: string;
  sdi: string;
  performance: string;
  method: string;
  reason: string;
}

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and line breaks inside quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], field = "", quoted = false, i = 0;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; i++; continue; }
    if (ch === ",") { row.push(field); field = ""; i++; continue; }
    if (ch === "\r") { i++; continue; }
    if (ch === "\n") { row.push(field); out.push(row); row = []; field = ""; i++; continue; }
    field += ch; i++;
  }
  if (field !== "" || row.length) { row.push(field); out.push(row); }
  return out.filter((r) => r.some((v) => v.trim() !== ""));
}

const usDate = (v: string): string | null => {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v.trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  return Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) ? null : iso;
};

/** One AnalyteDetail file, or why it isn't one. Rows that can't be read are listed, never guessed. */
export function parseApiAnalyteDetail(text: string, file: string): { rows: PtApiRow[]; problems: string[] } {
  const grid = parseCsv(text);
  const problems: string[] = [];
  if (!grid.length) return { rows: [], problems: [`${file}: the file is empty.`] };
  const head = grid[0].map((h) => h.trim());
  const missing = PT_API_COLUMNS.filter((c) => !head.includes(c));
  if (missing.length) return { rows: [], problems: [`${file}: not an API AnalyteDetail export (missing ${missing.join(", ")}).`] };
  const at = Object.fromEntries(PT_API_COLUMNS.map((c) => [c, head.indexOf(c)])) as Record<(typeof PT_API_COLUMNS)[number], number>;
  const rows: PtApiRow[] = [];
  grid.slice(1).forEach((cells, k) => {
    const line = k + 2;
    const get = (c: (typeof PT_API_COLUMNS)[number]) => String(cells[at[c]] ?? "").trim();
    const date = usDate(get("Evaluation Date"));
    const clia = get("CLIA #").toUpperCase();
    if (!date) { problems.push(`${file} line ${line}: Evaluation Date "${get("Evaluation Date")}" is not a date.`); return; }
    if (!/^\d{2}D\d{7}$/.test(clia)) { problems.push(`${file} line ${line}: CLIA # "${get("CLIA #")}" is not a CLIA number.`); return; }
    if (!get("Analyte") || !get("Performance")) { problems.push(`${file} line ${line}: no analyte or no performance.`); return; }
    rows.push({
      line, file, api_cust: get("API Cust #"), clia, lab_name: get("Lab Name"), year: get("Year"), event: get("Event"), kit: get("Kit"),
      evaluation_date: date, discipline: get("Discipline"), sub_specialty: get("Sub-specialty"), sample: get("Sample"), analyte: get("Analyte"),
      result: get("Result"), expected: get("Expected Result"), mean: get("Mean"), sdi: get("SDI"), performance: get("Performance"),
      method: get("Method"), reason: get("Reason Not Graded"),
    });
  });
  return { rows, problems };
}

/** API's "Reason Not Graded" codes and the VeritaPT reason each maps to. API's own words are kept beside it. */
export const PT_API_REASON_MAP: Record<string, string> = {
  "1": "insufficient_peers", // < 10 Participants
  "2": "no_consensus",
  "3": "see_data_summary",
  "6": "educational",
  "7": "insufficient_peers", // No Suitable Peer Group
  "8": "no_consensus",
  "9": "result_variance",
  "11": "insufficient_peers", // No Appropriate Peer Grp
};

/** The stored status and reason of one row. */
export function ptApiStatus(performance: string, reason: string): { pass_fail: "pass" | "fail" | "ungraded"; ungraded_reason: string | null; ungraded_reason_text: string | null } | null {
  const p = performance.trim().toLowerCase();
  if (p === "acceptable") return { pass_fail: "pass", ungraded_reason: null, ungraded_reason_text: null };
  if (p === "unacceptable") return { pass_fail: "fail", ungraded_reason: null, ungraded_reason_text: null };
  if (p !== "not graded") return null;
  const words = reason.trim();
  if (!words) return { pass_fail: "ungraded", ungraded_reason: "not_given", ungraded_reason_text: null };
  const code = /^(\d+)\s*-/.exec(words)?.[1] ?? "";
  return { pass_fail: "ungraded", ungraded_reason: PT_API_REASON_MAP[code] ?? "other", ungraded_reason_text: words };
}

/** A plain number, or null ("Negative", "Detected", "< 0.5", "" are not numbers). */
export const ptApiNumber = (v: string): number | null => (/^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v.trim()) : null);

/** A plain "low - high" range of numbers, or null. */
export function ptApiRange(v: string): { low: number; high: number } | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)\s*$/.exec(v);
  if (!m) return null;
  const low = Number(m[1]), high = Number(m[2]);
  return low <= high ? { low, high } : null;
}

/** The program a row belongs to: API, the discipline, the year (pt_enrollments_v2 vendor, program_name, year_enrolled). */
export const ptApiProgramName = (r: Pick<PtApiRow, "discipline">): string => r.discipline;
/** The event code every row of one event shares, so VeritaPT groups them (shared/ptEvents.ts ptEventKey). */
export const ptApiEventCode = (r: Pick<PtApiRow, "event">): string => `Event ${r.event}`;

/** What makes a row the same row on a rerun: every column but the line, with the count of identical rows before it. */
export function ptApiRowKeys(rows: PtApiRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = [r.clia, r.discipline, r.year, r.event, r.kit, r.sample, r.analyte, r.result, r.expected, r.mean, r.sdi, r.performance, r.method, r.reason, r.evaluation_date, r.sub_specialty].join("\u001f");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `api|${base}|#${n}`;
  });
}

/** A row's columns in VeritaPT's results (pt_events), before lab, program and batch are added. */
export function ptApiResultColumns(r: PtApiRow) {
  const status = ptApiStatus(r.performance, r.reason);
  const range = ptApiRange(r.expected);
  return status && {
    event_id: ptApiEventCode(r), event_name: null as string | null, event_date: r.evaluation_date, analyte: r.analyte,
    your_result: ptApiNumber(r.result), your_method: r.method || null, peer_mean: ptApiNumber(r.mean), peer_sd: null as number | null, peer_n: null as number | null,
    acceptable_low: range?.low ?? null, acceptable_high: range?.high ?? null, sdi: ptApiNumber(r.sdi),
    pass_fail: status.pass_fail, ungraded_reason: status.ungraded_reason, ungraded_reason_text: status.ungraded_reason_text,
    pt_sample: r.sample || null, result_text: r.result || null, expected_text: r.expected || null, pt_kit: r.kit || null, sub_specialty: r.sub_specialty || null,
  };
}
