// scripts/render-qc-value-sheet-pdf.mts
//
// Artifact receipt for QCVS (server/qcLotValueSheet.ts): renders the real VeritaQC monthly review PDF (the route's payload builder and
// renderer) for a scratch lab with three made-up lots, set up through the real routes:
//   A. a lot added with its value sheet
//   B. a lot saved before the value sheet existed (not recorded)
//   C. a lot corrected mid-month through POST .../qc/control-lots/:id/manufacturer-values, with runs before and after the correction
// The lab judges a lot on the manufacturer's range while it establishes its own, so a run inside the new range and outside the old one
// is flagged before the correction and not after. The month is the lab's current one (a correction is dated the day it is made).
// Writes to OUT: QCVS_A_value_sheet.pdf, QCVS_B_not_recorded.pdf, QCVS_C_corrected.pdf and QCVS_all_lots.pdf (the three, merged).
// Run: OUT=<dir> DB_PATH=<scratch db> JWT_SECRET=test-jwt-secret ADMIN_SECRET=test-admin-secret STRIPE_SECRET_KEY=sk_test_dummy STRIPE_WEBHOOK_SECRET=whsec_dummy npx tsx scripts/render-qc-value-sheet-pdf.mts
import fs from "node:fs";
import http from "node:http";
import express from "express";
import { createRequire } from "node:module";
import { registerRoutes } from "../server/routes";
import { db } from "../server/db";
import { buildMonthlyReviewPayload } from "../server/qcMonthlyReviewPayload";
import { renderMonthlyReviewPDF } from "../server/pdfQCMonthly";

(globalThis as any).require ??= createRequire(import.meta.url);
const OUT = process.env.OUT || ".";
fs.mkdirSync(OUT, { recursive: true });
const app = express();
app.use(express.json());
const server = http.createServer(app);
await registerRoutes(server, app);
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const addr = server.address();
const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
const sqlite = (db as any).$client;
const call = async (method: string, p: string, body: unknown, token?: string) => {
  const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as any;
  if (r.status >= 300) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const email = `qcvs-render-${Date.now()}@example.com`;
const reg = await call("POST", "/api/auth/register", { email, password: ["Qc", "render", "9!"].join("-"), name: "Dana Director", hipaa_acknowledged: true });
const labId = (await call("POST", "/api/admin/provision-demo-lab", { secret: process.env.ADMIN_SECRET, ownerEmail: email, labName: "Sample Regional Medical Center (QA)", plan: "hospital", isWarehouse: true })).labId;
sqlite.prepare("UPDATE labs SET is_demo = 0, clia_number = '22D0999999', time_zone = 'America/New_York' WHERE id = ?").run(labId);
await call("POST", "/api/admin/qc/rule-settings", { secret: process.env.ADMIN_SECRET, labId, establishingRules: "range" });
const T = reg.token, L = `/api/labs/${labId}`;
const lot = async (body: any) => (await call("POST", `${L}/qc/control-lots`, { manufacturer: "Made-up Controls", mfr_sd_interval: 2, ...body }, T)).lot.id as number;
const A = await lot({ analyte: "Glucose (Analyzer A)", level: "Level 1", lot_number: "GL-4471", mfr_mean: 100, mfr_sd: 3, mfr_range_low: 92, mfr_range_high: 108, mfr_value_source: "NOVA-ONE REV 06.24.2026" });
const B = Number(sqlite.prepare("INSERT INTO qc_control_lots (lab_id, analyte, level, lot_number, manufacturer, mfr_mean, mfr_sd, mfr_sd_interval, mfr_range_low, mfr_range_high, status, created_at, updated_at) VALUES (?, 'Glucose (Analyzer A)', 'Level 2', 'GL-4472', 'Made-up Controls', 300, 8, 2, 280, 320, 'active', datetime('now'), datetime('now'))").run(labId).lastInsertRowid);
const C = await lot({ analyte: "Glucose (Analyzer B)", level: "Level 1", lot_number: "GL-4471", mfr_mean: 100, mfr_sd: 2.5, mfr_range_low: 95, mfr_range_high: 105, mfr_value_source: "NOVA-ONE REV 03.12.2026" });

// The lab's month so far: runs on its first days, then the correction today, then runs after it.
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const [y, m, d] = today.split("-").map(Number);
const dayOf = (n: number) => `${y}-${String(m).padStart(2, "0")}-${String(Math.min(n, d)).padStart(2, "0")}`;
const run = (lotId: number, n: number, v: number, inst: string) => call("POST", `${L}/qc/results`, { control_lot_id: lotId, result_value: v, result_date: dayOf(n), instrument: inst }, T);
const early = [[1, 99.1, 298, 100.8], [1, 101.4, 305, 106.4], [1, 103.2, 311, 99.2], [2, 98.7, 294, 106.9]] as const;
for (const [n, a, b, c] of early) { await run(A, n, a, "Analyzer A"); await run(B, n, b, "Analyzer A"); await run(C, n, c, "Analyzer B"); }
const corr = await call("POST", `${L}/qc/control-lots/${C}/manufacturer-values`, {
  mfr_mean: 100, mfr_sd: 3, mfr_sd_interval: 2, mfr_range_low: 92, mfr_range_high: 108, mfr_value_source: "NOVA-ONE REV 06.24.2026",
  reason: "The insert in the box is the June 24, 2026 revision of this lot's value sheet; the lot held the March 12 numbers, so runs inside the revised range were flagged.",
}, T);
const late = [[d, 100.9, 301, 106.6], [d, 106.1, 299, 101.5], [d, 97.8, 316, 107.2]] as const;
for (const [n, a, b, c] of late) { await run(A, n, a, "Analyzer A"); await run(B, n, b, "Analyzer A"); await run(C, n, c, "Analyzer B"); }

const lab = sqlite.prepare("SELECT id, lab_name, clia_number FROM labs WHERE id = ?").get(labId);
const pdfs: Buffer[] = [];
for (const [id, name] of [[A, "A_value_sheet"], [B, "B_not_recorded"], [C, "C_corrected"]] as const) {
  // The lot as the PDF route reads it.
  const row = sqlite.prepare("SELECT id, analyte, level, lot_number, manufacturer, mfr_mean, mfr_sd, mfr_sd_interval, mfr_range_low, mfr_range_high, mfr_value_source FROM qc_control_lots WHERE id = ? AND lab_id = ?").get(id, labId);
  const buf = await renderMonthlyReviewPDF(buildMonthlyReviewPayload(sqlite, labId, row, lab, y, m));
  fs.writeFileSync(`${OUT}/QCVS_${name}.pdf`, buf);
  pdfs.push(buf);
}
const { PDFDocument } = await import("pdf-lib");
const merged = await PDFDocument.create();
for (const b of pdfs) { const doc = await PDFDocument.load(b); (await merged.copyPages(doc, doc.getPageIndices())).forEach((p) => merged.addPage(p)); }
fs.writeFileSync(`${OUT}/QCVS_all_lots.pdf`, Buffer.from(await merged.save()));
const flagged = sqlite.prepare("SELECT r.result_date, r.result_value, v.rule_code FROM qc_results r JOIN qc_rule_violations v ON v.qc_result_id = r.id WHERE r.control_lot_id = ? ORDER BY r.id").all(C);
console.log(JSON.stringify({ labId, lots: { A, B, C }, month: `${y}-${m}`, corrected: corr.lot, flaggedOnC: flagged, out: OUT }, null, 1));
server.close();
process.exit(0);
