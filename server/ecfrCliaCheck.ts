// server/ecfrCliaCheck.ts
//
// B25: the built-in CLIA allowable error limits (shared/cliaPresets.ts) checked against the live eCFR.
//   runWeeklyEcfrCliaCheck   the weekly job (server/index.ts): reads the eCFR (server/ecfrCliaFetch.ts), compares every preset
//                            (server/ecfrClia.ts), stores the comparison in ecfr_clia_checks, and when anything differs emails
//                            info@ once per change (ecfr_clia_alerts holds each change it sent, so the same change never repeats).
//                            Never a customer. Never changes a preset, a stored study or a verdict.
//   GET /api/admin/veritacheck/ecfr-clia-compare   header x-admin-secret only; a live comparison and the last stored one's summary.
//                            Writes nothing and sends nothing.
//   GET /api/veritacheck/ecfr-clia-status          any signed-in user; each preset's status from the LAST STORED comparison, for the
//                            line under the study picker (shared/ecfrCliaStatus.ts). No live call.
// Production calls the eCFR only from the weekly job and the admin route. Tests set ecfrCliaDeps.fetch to serve saved responses.

import crypto from "node:crypto";
import { fetchEcfrSubpartI, type EcfrSubpartIRaw, type FetchLike } from "./ecfrCliaFetch";
import { comparePresets, nameKey, parseSubpartI, type EcfrComparison, type PresetComparison } from "./ecfrClia";
import type { EcfrCliaStatusBody } from "../shared/ecfrCliaStatus";

type Sqlite = any;
const NOTIFY_TO = "info@veritaslabservices.com";
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Swapped by tests: the fetch the job and the admin route use (default: the real one) and the mail sender. */
export const ecfrCliaDeps: { fetch: FetchLike | null } = { fetch: null };
export const ecfrCliaMailer = {
  send: async (message: { to: string; subject: string; html: string }): Promise<void> => {
    if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set");
    const { Resend } = await import("resend");
    const out: any = await new Resend(process.env.RESEND_API_KEY).emails.send({ from: "VeritaAssure System <info@veritaslabservices.com>", ...message });
    if (out?.error) throw new Error(out.error.message || "Resend refused the message");
  },
};

export interface EcfrReport extends EcfrComparison {
  /** the eCFR's own "current as of" date */
  asOf: string;
  titleLatestAmendedOn: string | null;
  /** newest amendment date of each Subpart I section, from the eCFR */
  sectionAmendedOn: Record<string, string>;
  presets: Array<PresetComparison & { changedOn: string | null }>;
  sources: string[];
}

/** The comparison for one eCFR read. Pure. */
export function buildEcfrReport(raw: EcfrSubpartIRaw): EcfrReport {
  const c = comparePresets(parseSubpartI(raw.xml));
  return {
    ...c,
    asOf: raw.asOf,
    titleLatestAmendedOn: raw.titleLatestAmendedOn,
    sectionAmendedOn: raw.sectionAmendedOn,
    presets: c.presets.map((p) => ({ ...p, changedOn: raw.sectionAmendedOn[p.ecfrSection ?? p.section] ?? null })),
    sources: raw.urls,
  };
}

/** Reads the eCFR now and compares. Throws when the eCFR can't be read. */
export async function liveEcfrReport(): Promise<EcfrReport> {
  return buildEcfrReport(await fetchEcfrSubpartI(ecfrCliaDeps.fetch ?? (fetch as unknown as FetchLike)));
}

/** The last stored comparison that read the eCFR, or null. */
export function lastStoredCheck(sqlite: Sqlite): { id: number; checkedAt: string; report: EcfrReport } | null {
  const row = sqlite.prepare("SELECT id, checked_at, result_json FROM ecfr_clia_checks WHERE ok = 1 ORDER BY id DESC LIMIT 1").get() as any;
  if (!row) return null;
  try { return { id: Number(row.id), checkedAt: String(row.checked_at), report: JSON.parse(row.result_json) }; } catch { return null; }
}

/** The eCFR entries no preset names, as the FIRST stored comparison saw them: the baseline a new or changed one is measured from. */
export function notInListBaseline(sqlite: Sqlite): Set<string> | null {
  const row = sqlite.prepare("SELECT result_json FROM ecfr_clia_checks WHERE ok = 1 ORDER BY id ASC LIMIT 1").get() as any;
  if (!row) return null;
  try { return new Set((JSON.parse(row.result_json).notInOurList ?? []).map(ecfrOnlyKey)); } catch { return null; }
}
const ecfrOnlyKey = (e: { section: string; analyte: string; criterion: string }) => `${e.section}|${nameKey(e.analyte)}|${e.criterion}`;

/**
 * What needs Veritas's eye, one line per change: every preset that isn't Same (with the eCFR's text, so a further change to it is a
 * new line), every table the reader couldn't read, and every eCFR entry no preset names that is new or reads differently since the
 * first stored comparison (with no baseline yet, this comparison is the baseline).
 */
export function attentionItems(report: EcfrReport, baseline: Set<string> | null): string[] {
  const items: string[] = [];
  for (const p of report.presets) if (p.status !== "same") items.push(`preset|${p.label}|${p.status}|${p.ecfrSection ?? ""}|${p.ecfrText ?? ""}`);
  for (const pr of report.problems) items.push(`problem|${pr}`);
  if (baseline) for (const e of report.notInOurList) if (!baseline.has(ecfrOnlyKey(e))) items.push(`ecfr-only|${e.section}|${e.analyte}|${e.criterion}`);
  return items.sort();
}
const keyOf = (item: string) => crypto.createHash("sha256").update(item).digest("hex");

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const STATUS_WORDS: Record<string, string> = { same: "Same", different: "Different", not_found: "Not found in the eCFR", unreadable: "Couldn't be read" };

/** The info@ message: everything that needs review now, the changes not sent before marked "New". */
export function alertEmail(report: EcfrReport, baseline: Set<string> | null, fresh: Set<string>): { subject: string; html: string } {
  const td = 'style="padding:4px 8px;border:1px solid #ddd;vertical-align:top"';
  const isNew = (item: string) => (fresh.has(item) ? "New" : "Sent before");
  const off = report.presets.filter((p) => p.status !== "same");
  const added = baseline ? report.notInOurList.filter((e) => !baseline.has(ecfrOnlyKey(e))) : [];
  const parts: string[] = [];
  parts.push(`<p>The weekly check of the built-in CLIA allowable error limits against the eCFR (42 CFR 493 Subpart I, current as of ${esc(report.asOf)}) found something to review. No preset was changed; nothing stored changed.</p>`);
  if (off.length) {
    parts.push(`<p><strong>${off.length} preset${off.length === 1 ? "" : "s"} not the same as the eCFR</strong></p><table style="border-collapse:collapse;font-size:12px"><tr style="background:#f0f0f0"><th ${td}>Preset</th><th ${td}>Status</th><th ${td}>Ours</th><th ${td}>The eCFR says</th><th ${td}>Section, last amended</th><th ${td}>Note</th><th ${td}></th></tr>`
      + off.map((p) => `<tr><td ${td}>${esc(p.label)}</td><td ${td}>${esc(STATUS_WORDS[p.status])}</td><td ${td}>${esc(p.ours)}</td><td ${td}>${esc(p.ecfr ?? p.ecfrText ?? "")}</td><td ${td}>§${esc(p.ecfrSection ?? p.section)}, ${esc(p.changedOn ?? "")}</td><td ${td}>${esc(p.note ?? "")}</td><td ${td}>${isNew(`preset|${p.label}|${p.status}|${p.ecfrSection ?? ""}|${p.ecfrText ?? ""}`)}</td></tr>`).join("")
      + "</table>");
  }
  if (added.length) parts.push(`<p><strong>New or changed in the eCFR, not in our list</strong></p><ul>${added.map((e) => `<li>§${esc(e.section)} ${esc(e.analyte)}: ${esc(e.criterion)} (${isNew(`ecfr-only|${e.section}|${e.analyte}|${e.criterion}`)})</li>`).join("")}</ul>`);
  if (report.problems.length) parts.push(`<p><strong>Tables the reader couldn't read</strong></p><ul>${report.problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`);
  if (report.unreadable.length) parts.push(`<p><strong>Entries whose criterion couldn't be read</strong></p><ul>${report.unreadable.map((u) => `<li>§${esc(u.section)} ${esc(u.analyte)}: "${esc(u.text)}" (${esc(u.reason)})</li>`).join("")}</ul>`);
  parts.push(`<p style="color:#666">Presets: ${report.counts.same} same, ${report.counts.different} different, ${report.counts.notFound} not found, ${report.counts.unreadable} couldn't be read. The full comparison: GET /api/admin/veritacheck/ecfr-clia-compare (header x-admin-secret). Each change is emailed once.</p>`);
  const n = off.length;
  const subject = n
    ? `[VeritaAssure] eCFR check: ${n} CLIA preset${n === 1 ? "" : "s"} not the same as the eCFR as of ${report.asOf}`
    : `[VeritaAssure] eCFR check: the CLIA tables changed (eCFR as of ${report.asOf})`;
  return { subject, html: parts.join("\n") };
}

export interface WeeklyRunResult {
  ok: boolean;
  checkId: number | null;
  error?: string;
  counts?: EcfrReport["counts"];
  emailed: boolean;
  reason: string;
  /** the changes this run emailed (or tried to) */
  newChanges?: string[];
}

/** The weekly job. Never throws. */
export async function runWeeklyEcfrCliaCheck(sqlite: Sqlite, opts: { ranBy?: string; now?: () => Date } = {}): Promise<WeeklyRunResult> {
  const now = (opts.now ?? (() => new Date()))().toISOString();
  const ranBy = opts.ranBy ?? "weekly";
  let report: EcfrReport;
  try {
    report = await liveEcfrReport();
  } catch (err: any) {
    const error = String(err?.message || err).slice(0, 500);
    console.error("[ecfr-clia] Check failed:", error);
    let checkId: number | null = null;
    try { checkId = Number(sqlite.prepare("INSERT INTO ecfr_clia_checks (checked_at, ran_by, ok, error) VALUES (?, ?, 0, ?)").run(now, ranBy, error).lastInsertRowid); } catch { /* table missing: nothing to record into */ }
    return { ok: false, checkId, error, emailed: false, reason: "the eCFR couldn't be read" };
  }
  const baseline = notInListBaseline(sqlite);
  const c = report.counts;
  const checkId = Number(sqlite.prepare(
    `INSERT INTO ecfr_clia_checks (checked_at, ran_by, ok, ecfr_as_of, presets, same_count, different_count, not_found_count, unreadable_count, not_in_list_count, result_json)
     VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(now, ranBy, report.asOf, c.presets, c.same, c.different, c.notFound, c.unreadable, c.notInOurList, JSON.stringify(report)).lastInsertRowid);
  console.log(`[ecfr-clia] eCFR as of ${report.asOf}: ${c.same} same, ${c.different} different, ${c.notFound} not found, ${c.unreadable} unreadable, ${c.notInOurList} not in our list`);

  const items = attentionItems(report, baseline);
  if (!items.length) return { ok: true, checkId, counts: c, emailed: false, reason: "nothing differs" };
  const sent = sqlite.prepare("SELECT 1 FROM ecfr_clia_alerts WHERE change_key = ?");
  const fresh = items.filter((i) => !sent.get(keyOf(i)));
  if (!fresh.length) return { ok: true, checkId, counts: c, emailed: false, reason: "every change was already sent" };
  const mail = alertEmail(report, baseline, new Set(fresh));
  try {
    await ecfrCliaMailer.send({ to: NOTIFY_TO, ...mail });
  } catch (err: any) {
    console.error("[ecfr-clia] Alert send failed:", err?.message || err);
    return { ok: true, checkId, counts: c, emailed: false, reason: "the email couldn't be sent; the next run tries again", newChanges: fresh };
  }
  const log = sqlite.prepare("INSERT OR IGNORE INTO ecfr_clia_alerts (change_key, check_id, ecfr_as_of, item, subject, sent_to, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const i of fresh) log.run(keyOf(i), checkId, report.asOf, i, mail.subject, NOTIFY_TO, now);
  console.log(`[ecfr-clia] Alert sent to ${NOTIFY_TO} (${fresh.length} new change${fresh.length === 1 ? "" : "s"}): ${mail.subject}`);
  return { ok: true, checkId, counts: c, emailed: true, reason: "sent", newChanges: fresh };
}

/** True when no comparison has been stored in the last week (the boot catch-up runs the weekly job then). */
export function weeklyCheckIsDue(sqlite: Sqlite, now = new Date()): boolean {
  const last = sqlite.prepare("SELECT checked_at FROM ecfr_clia_checks WHERE ok = 1 ORDER BY id DESC LIMIT 1").get() as any;
  const t = last ? Date.parse(String(last.checked_at)) : NaN;
  return !Number.isFinite(t) || now.getTime() - t >= WEEK_MS;
}

let statusCache: { id: number; body: EcfrCliaStatusBody } | null = null;
/** Each preset's status from the last stored comparison: what the study picker reads. */
export function ecfrCliaStatus(sqlite: Sqlite): EcfrCliaStatusBody {
  const head = sqlite.prepare("SELECT id FROM ecfr_clia_checks WHERE ok = 1 ORDER BY id DESC LIMIT 1").get() as any;
  if (!head) return { checkedAt: null, asOf: null, presets: {} };
  if (statusCache && statusCache.id === Number(head.id)) return statusCache.body;
  const last = lastStoredCheck(sqlite);
  if (!last) return { checkedAt: null, asOf: null, presets: {} };
  const presets: EcfrCliaStatusBody["presets"] = {};
  for (const p of last.report.presets ?? []) presets[p.label] = { status: p.status, changedOn: p.changedOn ?? null };
  const body: EcfrCliaStatusBody = { checkedAt: last.checkedAt, asOf: last.report.asOf ?? null, presets };
  statusCache = { id: last.id, body };
  return body;
}

export function registerEcfrCliaRoutes(app: any, deps: { sqlite: () => Sqlite; authMiddleware: any; adminSecret: string | undefined }) {
  // The study picker's line. Public regulatory status, the same for every lab: no lab data, no names.
  app.get("/api/veritacheck/ecfr-clia-status", deps.authMiddleware, (_req: any, res: any) => {
    res.json(ecfrCliaStatus(deps.sqlite()));
  });

  // A live comparison for Veritas. Header only, so the secret never lands in a URL or a log. Read-only: nothing is written or sent.
  app.get("/api/admin/veritacheck/ecfr-clia-compare", async (req: any, res: any) => {
    if (!deps.adminSecret || req.headers["x-admin-secret"] !== deps.adminSecret) return res.status(403).json({ error: "forbidden" });
    const sqlite = deps.sqlite();
    const stored = lastStoredCheck(sqlite);
    const lastStored = stored ? { checkId: stored.id, checkedAt: stored.checkedAt, asOf: stored.report.asOf, counts: stored.report.counts } : null;
    const alertsSent = (sqlite.prepare("SELECT id, ecfr_as_of, subject, sent_at FROM ecfr_clia_alerts ORDER BY id DESC LIMIT 20").all() as any[])
      .map((a) => ({ id: a.id, asOf: a.ecfr_as_of, subject: a.subject, sentAt: a.sent_at }));
    try {
      const live = await liveEcfrReport();
      res.json({ live, lastStored, alertsSent });
    } catch (err: any) {
      res.status(502).json({ error: `the eCFR couldn't be read: ${String(err?.message || err).slice(0, 300)}`, lastStored, alertsSent });
    }
  });
}
