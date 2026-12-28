// scripts/veritadc-policystat-load.mts
//
// Bulk load of a lab's documents from a PolicyStat export into VeritaDC (Michael 2026-12-28, option 1, for Southern TN -
// Lawrenceburg), one document at a time, through POST /api/admin/veritadc/bulk-load/document (server/veritadcBulkLoad.ts).
// The MediaLab script is scripts/veritadc-bulk-load.mts; this one reads PolicyStat's layout instead:
//   - each top-level folder of the export is a manual, named exactly as the folder is;
//   - each PDF directly in it is a document, titled by its file name, or by the title its page footer prints when the export
//     cut the file name off (shared/policyStatText.ts); its first page gives the PolicyStat ID (the document
//     number), the status, and Effective / Approved / Next Review as month and year (kept as the 1st, shown as month only);
//   - its Approval Signatures table is its signature record, so no face page is sent and no version is given; its approval
//     count is the table's rows, never the date in each page footer;
//   - "<title> attachments" folders are not loaded; the forms in them are listed in attachments_for_later.csv.
// It reads each PDF's text with pdftotext (poppler), checks it with the product's patient-information patterns
// (shared/phiPatterns.ts, document variant) and holds any document they flag.
//
// Dry run (the default): reads the export and production through ADMIN_SECRET GET routes only; no code path to a POST.
// Real load: --apply --go "<who gave the go, when>". A document already loaded is recognized by its number and left alone.
//
//   tsx scripts/veritadc-policystat-load.mts --export-root <dir> --work-dir <dir> --lab-id N --lab-name "<exact name>"
//     --owner-user-id N [--apply --go "..."] [--reminders-start-on YYYY-MM-DD] [--base-url URL] [--pause-ms 150]
//   --correct (same arguments): compare the export with the documents already loaded and correct each approval count and
//     cut-off title that differs (POST /api/admin/veritadc/bulk-load/correct); a dry run unless --apply (and --go on production).
// ADMIN_SECRET comes from the environment and is never printed. Counts only on screen; titles go to the files in the work dir.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
(globalThis as any).require ??= createRequire(import.meta.url);

import { cleanCarriedTitle, monthYearToIso, POLICYSTAT_SOURCE, validateCarriedMeta, CARRIED_REVIEW_INTERVALS } from "../shared/policyCarriedOver";
import { detectPhiInDocumentText } from "../shared/phiPatterns";
import { policyStatApprovalRows, policyStatPrintedTitle } from "../shared/policyStatText";

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string, d?: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const need = (n: string) => { const v = opt(n); if (!v) throw new Error(`--${n} is required`); return v; };
const L = (p: string) => (process.platform === "win32" && !p.startsWith("\\\\?\\") ? "\\\\?\\" + path.resolve(p) : p);
const csvCell = (v: unknown) => { const s = v === null || v === undefined ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff"]);

function pdfText(file: string, workDir: string): string {
  let r = spawnSync("pdftotext", ["-layout", path.resolve(file), "-"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout?.trim()) {
    // A path too long for pdftotext: a short-named copy in the work folder, removed right after.
    const tmp = path.join(workDir, "_short.pdf");
    fs.copyFileSync(L(file), L(tmp));
    try { r = spawnSync("pdftotext", ["-layout", path.resolve(tmp), "-"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }); }
    finally { fs.rmSync(L(tmp), { force: true }); }
  }
  return r.stdout || "";
}

const field = (t: string, name: string) => (t.match(new RegExp(`${name.replace(/ /g, "\\s+")}:\\s*(.*)`)) || [])[1]?.trim() ?? "";
/** The VeritaDC review interval within 3 months of PolicyStat's gap, or null. */
const nearestInterval = (gap: number | null): number | null => {
  if (gap === null) return null;
  const hit = (CARRIED_REVIEW_INTERVALS as readonly number[]).filter((i) => i > 0).find((i) => Math.abs(i - gap) <= 3);
  return hit ?? null;
};
const monthsBetween = (a: string | null, b: string | null) => {
  if (!a || !b) return null;
  const [ay, am] = a.split("-").map(Number); const [by, bm] = b.split("-").map(Number);
  return (by - ay) * 12 + (bm - am);
};

async function main() {
  const apply = flag("apply");
  const baseUrl = String(opt("base-url", "https://www.veritaslabservices.com")).replace(/\/$/, "");
  const isProd = /veritaslabservices\.com/.test(baseUrl);
  const exportRoot = need("export-root");
  const workDir = need("work-dir");
  const labId = Number(need("lab-id"));
  const labName = need("lab-name");
  const ownerUserId = Number(need("owner-user-id"));
  const pauseMs = Number(opt("pause-ms", "150"));
  if (apply && isProd && !opt("go")) throw new Error('--apply against production needs --go "<who gave the go, when>"');
  if (apply && !process.env.ADMIN_SECRET) throw new Error("ADMIN_SECRET is not set");
  fs.mkdirSync(L(workDir), { recursive: true });
  const etToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const remindersStartOn = String(opt("reminders-start-on", new Date(Date.parse(`${etToday}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)));
  const batch = `policystat-${labId}-${etToday}`;

  // ── 1. Read the export ──
  type Doc = { manual: string; file: string; title: string; fileTitle: string; titleAsExported: string; fileStem: string; number: string; status: string; effective: string | null;
    approved: string | null; nextReview: string | null; interval: number; gap: number | null; approvalRows: number; phi: string[]; problems: string[]; bytes: number };
  const docs: Doc[] = [];
  const attachments: string[][] = [];
  for (const manual of fs.readdirSync(L(exportRoot)).sort()) {
    const mdir = path.join(exportRoot, manual);
    if (!fs.statSync(L(mdir)).isDirectory()) continue;
    const entries = fs.readdirSync(L(mdir)).sort();
    const stems = new Set(entries.filter((e) => e.toLowerCase().endsWith(".pdf")).map((e) => e.slice(0, -4)));
    for (const name of entries) {
      const p = path.join(mdir, name);
      if (fs.statSync(L(p)).isDirectory()) {
        // Not loaded: listed for a later call. Pictures shown inside the PDF are counted, forms are named.
        const files: string[] = [];
        const walk = (d: string) => { for (const f of fs.readdirSync(L(d))) { const q = path.join(d, f); if (fs.statSync(L(q)).isDirectory()) walk(q); else files.push(path.relative(p, q)); } };
        walk(p);
        const forms = files.filter((f) => !IMAGE.has(path.extname(f).toLowerCase()));
        const docTitle = name.endsWith(" attachments") ? name.slice(0, -" attachments".length) : name;
        attachments.push([manual, docTitle, stems.has(docTitle) ? "yes" : "no (name cut off in the export)", String(files.length - forms.length), String(forms.length),
          forms.map((f) => path.basename(f)).join(" | "), [...new Set(forms.map((f) => path.extname(f).toLowerCase().slice(1)))].join(", ")]);
        continue;
      }
      if (!name.toLowerCase().endsWith(".pdf")) continue;
      const t = pdfText(p, workDir);
      const first = t.split("\f")[0];
      const head = first.split("Applicability")[0];
      const sl = first.match(/Current Status:\s*(\S+).*?PolicyStat ID:\s*(\d+)/);
      const effective = monthYearToIso(field(head, "Effective"));
      const approved = monthYearToIso(field(head, "Approved"));
      const nextReview = monthYearToIso(field(head, "Next Review"));
      const sig = t.includes("Approval Signatures") ? t.split("Approval Signatures").pop()! : "";
      // Table rows only: the date in each page footer ("Retrieved MM/YYYY") isn't an approval (shared/policyStatText.ts).
      const approvalRows = policyStatApprovalRows(t);
      const gap = monthsBetween(approved, nextReview);
      const problems: string[] = [];
      if (!sl) problems.push("no_policystat_id");
      if (sl && sl[1] !== "Active") problems.push(`status_${sl[1]}`);
      if (!effective) problems.push("no_effective_date");
      if (!sig) problems.push("no_approval_signatures_table");
      // The document keeps PolicyStat's own next review date. The interval only sets the review after that one, and VeritaDC
      // takes 6, 12 or 24 months, so a gap within 3 months of one of them uses it (Lawrenceburg: 22 and 23 months -> 24) and
      // the gap PolicyStat had is kept in the results file. Anything further off is reported, not loaded.
      const interval = nextReview ? nearestInterval(gap) : 0;
      if (nextReview && interval === null) problems.push(`review_gap_${gap}_months`);
      const phi = detectPhiInDocumentText(t);
      if (phi.length) problems.push("phi_flag_held");
      const clean = cleanCarriedTitle(name);
      // The export cuts long file names off; the page footer prints the whole title (shared/policyStatText.ts).
      const printed = policyStatPrintedTitle(t, clean.title);
      docs.push({ manual, file: name, title: printed ?? clean.title, fileTitle: clean.title, titleAsExported: printed ?? name.slice(0, -4), fileStem: name.slice(0, -4), number: sl?.[2] ?? "", status: sl?.[1] ?? "",
        effective, approved, nextReview, interval: interval ?? 0, gap, approvalRows, phi, problems, bytes: fs.statSync(L(p)).size });
    }
  }
  const dupes = new Map<string, number>();
  for (const d of docs) if (d.number) dupes.set(d.number, (dupes.get(d.number) || 0) + 1);
  for (const d of docs) if (d.number && (dupes.get(d.number) || 0) > 1) d.problems.push("number_repeated");

  const metaFor = (d: Doc) => ({
    labId, expectedLabName: labName, ownerUserId, batch, loadedBy: "Veritas Lab Services (PolicyStat export load)",
    sourceSystem: POLICYSTAT_SOURCE, sourceKind: "policystat", sourceStatus: d.status || null, docNumber: d.number, title: d.title,
    titleAsExported: d.titleAsExported, version: null, effectiveDate: d.effective, lastApprovalOrReview: d.approved, nextReviewDue: d.nextReview,
    reviewIntervalMonths: d.interval, remindersStartOn, author: null, approvalRows: d.approvalRows, reviewRows: 0, versionCount: 0,
    manualPath: [d.manual], alsoFiledIn: [], convertedFrom: null, originalFilename: null,
  });
  for (const d of docs) {
    if (d.problems.length) continue;
    const v = validateCarriedMeta(metaFor(d));
    if (!v.ok) d.problems.push(`meta:${v.problems.join("+")}`);
  }

  // ── 2. Production, read-only ──
  const secret = process.env.ADMIN_SECRET || "";
  const st = secret ? await fetch(`${baseUrl}/api/admin/veritadc/bulk-load/status?labId=${labId}`, { headers: { "x-admin-secret": secret } }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) })).catch(() => null) : null;
  const statusLive = st?.status === 200 && st.body?.labId === labId;
  const already = new Set<string>((st?.body?.carriedNumbers || []).map((s: string) => s.toLowerCase()));
  const stop: string[] = [];
  if (!statusLive) stop.push("the status route didn't answer for this lab");
  if (statusLive && st!.body.labName !== labName) stop.push(`lab ${labId} is "${st!.body.labName}", not "${labName}"`);

  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);

  // ── Correct documents already loaded (--correct): their approval count and a title the export cut off ──
  // Compares what this export reads now with what the lab holds (GET .../bulk-load/carried) and corrects a difference
  // through POST .../bulk-load/correct, one document at a time. A title is corrected only while it is still the file
  // name's title the load gave it, so a title the lab changed since is left alone. Dry run unless --apply.
  if (flag("correct")) {
    if (!secret) throw new Error("ADMIN_SECRET is not set");
    if (stop.length) { for (const s of stop) console.log(`STOP: ${s}`); throw new Error("Preflight refused the correction. Nothing was sent."); }
    const held = await fetch(`${baseUrl}/api/admin/veritadc/bulk-load/carried?labId=${labId}`, { headers: { "x-admin-secret": secret } }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    if (held.status !== 200 || held.body?.labId !== labId) throw new Error(`the carried-documents route answered ${held.status}`);
    const byNumber = new Map<string, any>((held.body.documents as any[]).map((r) => [String(r.docNumber).toLowerCase(), r]));
    const cpath = path.join(workDir, `policystat_correct_${apply ? "apply" : "dryrun"}_${stamp}.csv`);
    const ccols = ["manual", "file", "policystat_id", "document_id", "approval_rows_held", "approval_rows_read", "title_held", "title_read", "result", "detail"];
    fs.writeFileSync(L(cpath), "\ufeff" + ccols.join(",") + "\n");
    const counts: Record<string, number> = {};
    let rowsToFix = 0, titlesToFix = 0;
    for (const d of docs) {
      const h = d.number ? byNumber.get(d.number.toLowerCase()) : undefined;
      const line = (result: string, detail = "") => {
        counts[result] = (counts[result] || 0) + 1;
        fs.appendFileSync(L(cpath), [d.manual, d.file, d.number, h?.documentId ?? "", h?.approvalRows ?? "", d.approvalRows, h?.title ?? "", d.title, result, detail].map(csvCell).join(",") + "\n");
      };
      if (!h) { line("not_held_in_lab"); continue; }
      if (!h.signaturesInDocument) { line("not_a_policystat_record"); continue; }
      const set: Record<string, unknown> = {};
      let note = "";
      if (h.approvalRows !== d.approvalRows) set.approvalRows = d.approvalRows;
      if (d.title !== h.title) {
        if (h.title === d.fileTitle) {
          set.title = d.title;
          // "Title in PolicyStat" on the panel: PolicyStat's own title is the footer's, not the cut-off file name.
          if (h.titleAsExported === d.fileStem && d.titleAsExported !== d.fileStem) set.titleAsExported = d.titleAsExported;
        }
        else note = "title left alone: the lab's title isn't the one the load gave";
      }
      if (!Object.keys(set).length) { line(note ? "title_changed_since_left_alone" : "no_change", note); continue; }
      if ("approvalRows" in set) rowsToFix++;
      if ("title" in set) titlesToFix++;
      if (!apply) { line("would_correct", [Object.keys(set).join("+"), note].filter(Boolean).join("; ")); continue; }
      const r = await fetch(`${baseUrl}/api/admin/veritadc/bulk-load/correct`, {
        method: "POST",
        headers: { "x-admin-secret": secret, "Content-Type": "application/json" },
        body: JSON.stringify({ labId, expectedLabName: labName, documentId: h.documentId, docNumber: d.number, expect: { approvalRows: h.approvalRows, title: h.title, titleAsExported: h.titleAsExported ?? "" }, set, correctedBy: "Veritas Lab Services (PolicyStat load correction)", go: String(opt("go", "local run")), batch }),
      });
      const b: any = await r.json().catch(() => ({}));
      line(b.result || "failed", b.code || [(b.changed || []).join("+"), note].filter(Boolean).join("; "));
      if (pauseMs) await new Promise((ok) => setTimeout(ok, pauseMs));
    }
    const csummary = { mode: apply ? "correct_apply" : "correct_dryrun", baseUrl, labId, labName, documentsRead: docs.length, held: byNumber.size, approvalCountsToCorrect: rowsToFix, titlesToCorrect: titlesToFix, outcome: counts, file: cpath };
    fs.writeFileSync(L(path.join(workDir, `policystat_correct_summary_${stamp}.json`)), JSON.stringify(csummary, null, 2));
    console.log(JSON.stringify(csummary, null, 2));
    process.exit(apply && (counts.failed || 0) > 0 ? 2 : 0);
  }

  // ── 3. Send, or say what would be sent ──
  const mode = apply ? "load" : "dryrun";
  const resultsPath = path.join(workDir, `policystat_${mode}_results_${stamp}.csv`);
  const cols = ["manual", "file", "title", "policystat_id", "status", "effective", "approved", "next_review", "review_interval_months", "policystat_gap_months", "approval_rows", "bytes", "phi_labels", "result", "detail", "document_id"];
  fs.writeFileSync(L(resultsPath), "\ufeff" + cols.join(",") + "\n");
  const row = (d: Doc, result: string, detail = "", id = "") => fs.appendFileSync(L(resultsPath), [d.manual, d.file, d.title, d.number, d.status, d.effective, d.approved, d.nextReview, d.interval, d.gap, d.approvalRows, d.bytes, d.phi.join("+"), result, detail, id].map(csvCell).join(",") + "\n");
  const outcome: Record<string, number> = {};
  const perManual: Record<string, Record<string, number>> = {};
  const bump = (m: string, k: string) => { (perManual[m] ||= {})[k] = (perManual[m][k] || 0) + 1; outcome[k] = (outcome[k] || 0) + 1; };
  if (apply && stop.length) { for (const s of stop) console.log(`STOP: ${s}`); throw new Error("Preflight refused the load. Nothing was sent."); }
  for (const d of docs) {
    if (d.problems.length) { bump(d.manual, d.problems.includes("phi_flag_held") ? "held_phi" : "not_loaded"); row(d, d.problems.includes("phi_flag_held") ? "held_phi" : "not_loaded", d.problems.join("; ")); continue; }
    if (!apply) { const r = already.has(d.number.toLowerCase()) ? "would_skip_already_loaded" : "would_load"; bump(d.manual, r); row(d, r); continue; }
    const fd = new FormData();
    fd.append("meta", JSON.stringify(metaFor(d)));
    fd.append("document", new Blob([fs.readFileSync(L(path.join(exportRoot, d.manual, d.file)))]), "document.pdf");
    let result = "failed", detail = "", id = "";
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const r = await fetch(`${baseUrl}/api/admin/veritadc/bulk-load/document`, { method: "POST", headers: { "x-admin-secret": secret }, body: fd });
        const b: any = await r.json().catch(() => ({}));
        if (r.status >= 500 && r.status !== 507 && attempt < 3) { await new Promise((ok) => setTimeout(ok, attempt * 5000)); continue; }
        result = b.result || "failed";
        detail = b.code ? `${b.code}${b.problems ? `: ${b.problems.join(", ")}` : ""}` : "";
        id = b.documentId ? String(b.documentId) : "";
        break;
      } catch (e: any) { detail = `network: ${String(e?.code || e?.name || "error")}`; if (attempt < 3) await new Promise((ok) => setTimeout(ok, attempt * 5000)); }
    }
    bump(d.manual, result);
    row(d, result, detail, id);
    if (detail === "VOLUME_LOW") break;
    if (pauseMs) await new Promise((ok) => setTimeout(ok, pauseMs));
  }

  const attPath = path.join(workDir, "attachments_for_later.csv");
  fs.writeFileSync(L(attPath), "\ufeff" + ["manual", "document_title", "matches_a_document", "pictures", "forms_and_files", "form_file_names", "form_types"].join(",") + "\n"
    + attachments.map((a) => a.map(csvCell).join(",")).join("\n") + "\n");
  const summary = {
    mode, baseUrl, labId, labName, ownerUserId, batch, remindersStartOn, documents: docs.length, outcome, perManual,
    productionBefore: statusLive ? { documents: st!.body.documents, manuals: st!.body.manuals, forCarried: st!.body.forCarried } : null,
    stop, attachmentFolders: attachments.length, attachmentFoldersWithForms: attachments.filter((a) => Number(a[4]) > 0).length,
    files: { results: resultsPath, attachments: attPath },
  };
  fs.writeFileSync(L(path.join(workDir, `policystat_${mode}_summary_${stamp}.json`)), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ...summary, perManual: Object.fromEntries(Object.entries(perManual).map(([m, c]) => [m, c])) }, null, 2));
  process.exit(apply && (outcome.failed || 0) > 0 ? 2 : 0);
}

main().catch((e) => { console.error(String(e?.message || e)); process.exit(1); });
