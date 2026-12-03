// server/crossLabMenu.ts
//
// The test menu and the missing verification studies across a system's laboratories (B23, 2026-12-03). Two reads for the
// readiness system view, beside the open findings list (GET /api/readiness/rollup/findings, server/systemFindings.ts), with its
// access rule exactly: an active org_owner or org_admin of at least one organization (403 SYSTEM_LEADER_ONLY for anyone else,
// a lab's own owner, a Staff login and Veritas support included), and the laboratories the readiness roll-up gives that
// person (the routes' rollupLabsForRequest over rollupLabsFor; 403 PLAN_REQUIRED when no plan covers them). A laboratory whose
// trial has ended is closed to everyone, so it stays out, as it does from the findings list. The system, group and laboratory
// filters only take laboratories away; an id outside the reader's view is ignored, so it can't show anything.
//
// The menu is each laboratory's own VeritaMap: one row per active test on an analyzer (veritamap_instrument_tests), the
// analyzer named as Coverage names it (instLabel). The missing studies are each laboratory's own Coverage, never a second
// calculation: computeCoverageFrom over coverageInputsForLab (what computeCoverageForLab works out, without the outside
// records' list, which carries people's names) on the laboratory's own calendar day. A row is a calibration verification or
// linearity requirement that is missing (nothing on file, the latest failed, or not signed) or overdue, a method comparison
// not done this cycle, or, as its own status, a requirement whose study is on file for another analyzer (Coverage's Review).
// So a laboratory's missing and overdue rows number its Coverage summary's linearityMissing plus methodComparisonsNeeded less
// methodComparisonsDone, and its rows to review its linearityReview.
//
// Read only: nothing here writes to any laboratory. No person's name is read or sent.
import type { Express } from "express";
import { managedOrganizations, rollupGroupsFor, type RollupLabRow } from "./rollupGroups";
import { computeCoverageFrom, coverageInputsForLab, instLabel, type CoverageResult } from "./veritacheckCoverage";
import { labTimeZoneOf, labToday, withLabClock } from "./dateLocal";

export interface CrossLabFilter {
  organizationId: number | null;
  group: "all" | "none" | number;
  labId: number | null;
  analyzer: string; // part of an analyzer's name, any case
  test: string;     // part of a test's name, any case
}

export interface CrossLabLab { lab_id: number; lab_name: string; clia_number: string | null; organization_id: number | null; organization_name: string | null; groups: string[] }
export interface CrossLabGroup { id: number; name: string; kind: string; lab_ids: number[] }
export interface CrossLabScope { labs: CrossLabLab[]; groups: CrossLabGroup[]; shown: RollupLabRow[]; filter: CrossLabFilter }

const FILTER_TEXT_MAX = 80;

export function parseCrossLabFilter(q: any): CrossLabFilter {
  const id = (v: unknown): number | null => { const n = Number(v); return v != null && v !== "" && Number.isInteger(n) && n > 0 ? n : null; };
  const text = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, FILTER_TEXT_MAX);
  const g = String(q?.group ?? "");
  return { organizationId: id(q?.organizationId), group: g === "none" ? "none" : id(g) ?? "all", labId: id(q?.labId), analyzer: text(q?.analyzer), test: text(q?.test) };
}

const trialEnded = (l: RollupLabRow) => Number(l.is_trial) === 1 && !!l.subscription_expires_at && new Date() >= new Date(l.subscription_expires_at);
const labNameOf = (l: RollupLabRow) => l.lab_name || l.clia_number || `Laboratory ${l.id}`;
const contains = (hay: string, needle: string) => !needle || hay.toLowerCase().includes(needle.toLowerCase());
const byText = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

/**
 * The laboratories of the view and what the filters leave. `labs` is the roll-up's list (already cut to the reader); the
 * system filter keeps one organization of it, a group keeps that group's laboratories ("none": those in none of the groups
 * shown), and a laboratory filter keeps one. Each answers as "all" when it names nothing in the view.
 */
export function crossLabScope(sqlite: any, userId: number, labs: RollupLabRow[], f: CrossLabFilter): CrossLabScope {
  let inView = labs.filter((l) => !trialEnded(l));
  const organizationId = f.organizationId != null && inView.some((l) => l.organization_id === f.organizationId) ? f.organizationId : null;
  if (organizationId != null) inView = inView.filter((l) => l.organization_id === organizationId);
  const ids = new Set(inView.map((l) => l.id));
  // The reader's groups (already cut to the labs they see), cut again to this view; a group with none of them isn't offered.
  const groups: CrossLabGroup[] = rollupGroupsFor(sqlite, userId).groups
    .map((g) => ({ id: g.id, name: g.name, kind: g.kind, lab_ids: g.lab_ids.filter((id) => ids.has(id)) }))
    .filter((g) => g.lab_ids.length > 0);
  const grouped = new Set(groups.flatMap((g) => g.lab_ids));
  const picked = typeof f.group === "number" ? groups.find((g) => g.id === f.group) ?? null : null;
  const group: CrossLabFilter["group"] = f.group === "none" && groups.length && inView.some((l) => !grouped.has(l.id)) ? "none" : picked ? picked.id : "all";
  let shown = group === "all" ? inView : group === "none" ? inView.filter((l) => !grouped.has(l.id)) : inView.filter((l) => picked!.lab_ids.includes(l.id));
  const labId = f.labId != null && ids.has(f.labId) ? f.labId : null;
  if (labId != null) shown = shown.filter((l) => l.id === labId);
  const groupNames = new Map<number, string[]>();
  for (const g of groups) for (const id of g.lab_ids) groupNames.set(id, [...(groupNames.get(id) ?? []), g.name]);
  return {
    labs: inView.map((l) => ({ lab_id: l.id, lab_name: labNameOf(l), clia_number: l.clia_number ?? null, organization_id: l.organization_id ?? null, organization_name: l.organization_name ?? null, groups: groupNames.get(l.id) ?? [] })),
    groups, shown, filter: { organizationId, group, labId, analyzer: f.analyzer, test: f.test },
  };
}

/** Who a workbook is prepared for: the organization (or organizations) of the laboratories in it, and how many. */
export function preparedFor(labs: { organization_name: string | null }[]): string {
  const orgs = [...new Set(labs.map((l) => l.organization_name).filter((n): n is string => !!n))].sort(byText);
  const who = orgs.length ? orgs.join(", ") : "Your laboratories";
  // An Excel header or footer over 255 characters opens only in repair mode; the name is cut well inside that.
  return `${who.length > 120 ? `${who.slice(0, 117)}...` : who}, ${labs.length} ${labs.length === 1 ? "laboratory" : "laboratories"}`;
}

// ── The test menu ────────────────────────────────────────────────────────────

export interface MenuRow { lab_id: number; lab_name: string; clia_number: string | null; groups: string[]; analyzer: string; analyzer_model: string; test: string; specialty: string; complexity: string }
export interface MenuByTest { test: string; labs: number; analyzers: number; models: { analyzer_model: string; labs: number; analyzers: number }[] }
export interface MenuByLab { lab_id: number; lab_name: string; clia_number: string | null; groups: string[]; has_menu: boolean; analyzers: number; tests: number }
export interface CrossLabMenu {
  labs: CrossLabLab[]; groups: CrossLabGroup[]; filter: CrossLabFilter;
  totals: { labs: number; analyzers: number; tests: number; rows: number };
  by_test: MenuByTest[]; by_lab: MenuByLab[]; rows: MenuRow[]; prepared_for: string; generated: string;
}

const testKey = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** How many laboratories run each test, and on which analyzer models, over the rows given. */
export function menuByTest(rows: { lab_id: number; analyzer: string; analyzer_model: string; test: string }[]): MenuByTest[] {
  const tests = new Map<string, { test: string; labs: Set<number>; analyzers: Set<string>; models: Map<string, { analyzer_model: string; labs: Set<number>; analyzers: Set<string> }> }>();
  for (const r of rows) {
    const k = testKey(r.test);
    let t = tests.get(k);
    if (!t) { t = { test: r.test.trim(), labs: new Set(), analyzers: new Set(), models: new Map() }; tests.set(k, t); }
    const unit = `${r.lab_id}|${r.analyzer}`;
    t.labs.add(r.lab_id); t.analyzers.add(unit);
    const mk = testKey(r.analyzer_model);
    let m = t.models.get(mk);
    if (!m) { m = { analyzer_model: r.analyzer_model.trim(), labs: new Set(), analyzers: new Set() }; t.models.set(mk, m); }
    m.labs.add(r.lab_id); m.analyzers.add(unit);
  }
  return [...tests.values()]
    .map((t) => ({
      test: t.test, labs: t.labs.size, analyzers: t.analyzers.size,
      models: [...t.models.values()].map((m) => ({ analyzer_model: m.analyzer_model, labs: m.labs.size, analyzers: m.analyzers.size }))
        .sort((a, b) => b.labs - a.labs || b.analyzers - a.analyzers || byText(a.analyzer_model, b.analyzer_model)),
    }))
    .sort((a, b) => b.labs - a.labs || b.analyzers - a.analyzers || byText(a.test, b.test));
}

export function crossLabMenu(sqlite: any, scope: CrossLabScope): CrossLabMenu {
  // An analyzer is named only when it is on one of the laboratory's own maps, as Coverage names it; otherwise "(unknown)".
  const stmt = sqlite.prepare(
    `SELECT it.instrument_id, it.analyte, it.specialty, it.complexity, i.instrument_name, i.nickname, i.serial_number
       FROM veritamap_instrument_tests it
       JOIN veritamap_maps m ON m.id = it.map_id
       LEFT JOIN veritamap_instruments i ON i.id = it.instrument_id AND i.map_id IN (SELECT id FROM veritamap_maps WHERE lab_id = m.lab_id)
      WHERE m.lab_id = ? AND (it.active = 1 OR it.active IS NULL)`
  );
  const lab = new Map(scope.labs.map((l) => [l.lab_id, l]));
  const rows: MenuRow[] = [];
  const by_lab: MenuByLab[] = [];
  for (const l of scope.shown) {
    const info = lab.get(l.id)!;
    const all = (stmt.all(l.id) as any[]).map((r) => ({
      lab_id: l.id, lab_name: info.lab_name, clia_number: info.clia_number, groups: info.groups,
      analyzer: r.instrument_name ? instLabel(r) : "(unknown)", analyzer_model: r.instrument_name || "(unknown)",
      test: String(r.analyte ?? ""), specialty: String(r.specialty ?? ""), complexity: String(r.complexity ?? ""),
    }));
    const mine = all.filter((r) => contains(r.analyzer, scope.filter.analyzer) && contains(r.test, scope.filter.test));
    rows.push(...mine);
    by_lab.push({ lab_id: l.id, lab_name: info.lab_name, clia_number: info.clia_number, groups: info.groups, has_menu: all.length > 0, analyzers: new Set(mine.map((r) => r.analyzer)).size, tests: mine.length });
  }
  rows.sort((a, b) => byText(a.lab_name, b.lab_name) || a.lab_id - b.lab_id || byText(a.analyzer, b.analyzer) || byText(a.test, b.test));
  by_lab.sort((a, b) => byText(a.lab_name, b.lab_name) || a.lab_id - b.lab_id);
  const by_test = menuByTest(rows);
  return {
    labs: scope.labs, groups: scope.groups, filter: scope.filter,
    totals: { labs: new Set(rows.map((r) => r.lab_id)).size, analyzers: new Set(rows.map((r) => `${r.lab_id}|${r.analyzer}`)).size, tests: by_test.length, rows: rows.length },
    by_test, by_lab, rows, prepared_for: preparedFor(scope.shown.map((l) => ({ organization_name: l.organization_name ?? null }))), generated: labToday(),
  };
}

// ── The missing verification studies ────────────────────────────────────────

export type GapStatus = "overdue" | "missing" | "review";
export type GapRequirement = "cal_ver" | "method_comparison";
export const GAP_STATUS_LABEL: Record<GapStatus, string> = { overdue: "Overdue", missing: "Missing", review: "To review" };
export const GAP_REQUIREMENT_LABEL: Record<GapRequirement, string> = { cal_ver: "Calibration verification / linearity", method_comparison: "Method comparison" };

export interface GapItem { requirement: GapRequirement; analyzer: string; test: string; specialty: string; status: GapStatus; reason: string; due_on: string | null }
export interface GapRow extends GapItem { lab_id: number; lab_name: string; clia_number: string | null; groups: string[] }
export interface GapByLab { lab_id: number; lab_name: string; clia_number: string | null; groups: string[]; has_map: boolean; missing: number; overdue: number; review: number }
export interface CrossLabGaps {
  labs: CrossLabLab[]; groups: CrossLabGroup[]; filter: CrossLabFilter;
  totals: { labs: number; missing: number; overdue: number; review: number; rows: number };
  by_lab: GapByLab[]; rows: GapRow[]; prepared_for: string; generated: string;
}

/**
 * What one laboratory's Coverage still owes, one item per requirement. Exempt and covered rows, and comparisons done this
 * cycle, aren't listed. An overdue requirement is one whose last signed study's next-due date has passed (Coverage's own
 * flag, on the laboratory's day); a missing one has no date to count from.
 */
export function gapsFromCoverage(cov: Pick<CoverageResult, "rows" | "methodComparisons">): GapItem[] {
  const out: GapItem[] = [];
  for (const r of cov.rows) {
    if (r.linearityStatus === "exempt" || r.linearityStatus === "covered") continue;
    const base = { requirement: "cal_ver" as const, analyzer: r.instrument, test: r.analyte, specialty: r.specialty || "" };
    if (r.linearityStatus === "review") out.push({ ...base, status: "review", reason: "A study for this test is on file for another analyzer", due_on: null });
    else if (r.overdue) out.push({ ...base, status: "overdue", reason: `Was due ${r.nextDueOn}`, due_on: r.nextDueOn });
    else out.push({ ...base, status: "missing", reason: r.status === "failed" ? "The latest study failed" : r.status === "completed_unsigned" ? "The latest study is not signed" : "No study on file", due_on: null });
  }
  const specialtyOf = new Map<string, string>();
  for (const r of cov.rows) if (r.specialty && !specialtyOf.has(r.analyte)) specialtyOf.set(r.analyte, r.specialty);
  for (const m of cov.methodComparisons) {
    if (m.signed && !!m.nextDueOn && !m.overdue) continue; // done this cycle
    const base = { requirement: "method_comparison" as const, analyzer: m.instruments.join(", "), test: m.analyte, specialty: specialtyOf.get(m.analyte) || "" };
    if (m.overdue) out.push({ ...base, status: "overdue", reason: `Was due ${m.nextDueOn}`, due_on: m.nextDueOn });
    else out.push({
      ...base, status: "missing", due_on: null,
      reason: m.status === "failed" ? "The latest comparison failed" : m.status === "completed_unsigned" ? "The latest comparison is not signed" : m.signed ? "The signed comparison has no date" : "No comparison on file",
    });
  }
  return out;
}

const STATUS_ORDER: Record<GapStatus, number> = { overdue: 0, missing: 1, review: 2 };

export async function crossLabGaps(sqlite: any, scope: CrossLabScope): Promise<CrossLabGaps> {
  const lab = new Map(scope.labs.map((l) => [l.lab_id, l]));
  const rows: GapRow[] = [];
  const by_lab: GapByLab[] = [];
  let turn = performance.now();
  for (const l of scope.shown) {
    const info = lab.get(l.id)!;
    // Each laboratory on its own calendar day, the one its own Coverage page uses.
    const cov = withLabClock(labTimeZoneOf(l), () => { const i = coverageInputsForLab(sqlite, l.id); return computeCoverageFrom(i.instruments, i.combos, i.studies, i.outside); });
    const mine = gapsFromCoverage(cov).filter((g) => contains(g.analyzer, scope.filter.analyzer) && contains(g.test, scope.filter.test));
    rows.push(...mine.map((g) => ({ lab_id: l.id, lab_name: info.lab_name, clia_number: info.clia_number, groups: info.groups, ...g })));
    const n = (s: GapStatus) => mine.filter((g) => g.status === s).length;
    by_lab.push({ lab_id: l.id, lab_name: info.lab_name, clia_number: info.clia_number, groups: info.groups, has_map: cov.hasMap, missing: n("missing"), overdue: n("overdue"), review: n("review") });
    // Working a big laboratory's coverage out takes tens of milliseconds: let other requests in between laboratories.
    if (performance.now() - turn > 50) { await new Promise((r) => setImmediate(r)); turn = performance.now(); }
  }
  rows.sort((a, b) => byText(a.lab_name, b.lab_name) || a.lab_id - b.lab_id || STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || byText(a.test, b.test) || byText(a.analyzer, b.analyzer));
  by_lab.sort((a, b) => byText(a.lab_name, b.lab_name) || a.lab_id - b.lab_id);
  const count = (s: GapStatus) => rows.filter((r) => r.status === s).length;
  return {
    labs: scope.labs, groups: scope.groups, filter: scope.filter,
    totals: { labs: new Set(rows.map((r) => r.lab_id)).size, missing: count("missing"), overdue: count("overdue"), review: count("review"), rows: rows.length },
    by_lab, rows, prepared_for: preparedFor(scope.shown.map((l) => ({ organization_name: l.organization_name ?? null }))), generated: labToday(),
  };
}

// ── Routes ──────────────────────────────────────────────────────────────────

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * GET /api/readiness/rollup/test-menu and /api/readiness/rollup/verification-gaps, each with a .xlsx twin taking the same
 * query (organizationId, group = a group id or "none", labId, analyzer, test). rollupLabsForRequest is the roll-up's own
 * list for the request (server/routes.ts), the one the findings list reads.
 */
export function registerCrossLabRoutes(app: Express, deps: { authMiddleware: any; sqlite: () => any; rollupLabsForRequest: (sqlite: any, req: any) => RollupLabRow[] | null }) {
  const { authMiddleware } = deps;
  // The findings list's refusals, word for word: a system leader first, then a plan that covers the roll-up.
  const scopeFor = (req: any, res: any): CrossLabScope | null => {
    const sqlite = deps.sqlite();
    if (!managedOrganizations(sqlite, req.userId).length) {
      res.status(403).json({ error: "This list is for the owner or an admin of a system of laboratories.", code: "SYSTEM_LEADER_ONLY" });
      return null;
    }
    const labs = deps.rollupLabsForRequest(sqlite, req);
    if (!labs) { res.status(403).json({ error: "A VeritaAssure subscription is required", code: "PLAN_REQUIRED" }); return null; }
    return crossLabScope(sqlite, req.userId, labs, parseCrossLabFilter(req.query));
  };
  const failed = (res: any, what: string, err: any) => {
    console.error(`[readiness/${what}] failed:`, err?.message || err);
    if (!res.headersSent) res.status(500).json({ error: "That didn't load. Try again." });
  };
  const sendXlsx = (res: any, buf: Buffer, filename: string) => {
    res.setHeader("Content-Type", XLSX);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(buf);
  };

  app.get("/api/readiness/rollup/test-menu", authMiddleware, (req: any, res: any) => {
    try {
      const scope = scopeFor(req, res);
      if (scope) res.json(crossLabMenu(deps.sqlite(), scope));
    } catch (err) { failed(res, "test-menu", err); }
  });
  app.get("/api/readiness/rollup/test-menu.xlsx", authMiddleware, async (req: any, res: any) => {
    try {
      const scope = scopeFor(req, res);
      if (!scope) return;
      const menu = crossLabMenu(deps.sqlite(), scope);
      const { crossLabMenuExcel, crossLabMenuFilename } = await import("./crossLabMenuExcel");
      sendXlsx(res, await crossLabMenuExcel(menu), crossLabMenuFilename(menu));
    } catch (err) { failed(res, "test-menu.xlsx", err); }
  });
  app.get("/api/readiness/rollup/verification-gaps", authMiddleware, async (req: any, res: any) => {
    try {
      const scope = scopeFor(req, res);
      if (scope) res.json(await crossLabGaps(deps.sqlite(), scope));
    } catch (err) { failed(res, "verification-gaps", err); }
  });
  app.get("/api/readiness/rollup/verification-gaps.xlsx", authMiddleware, async (req: any, res: any) => {
    try {
      const scope = scopeFor(req, res);
      if (!scope) return;
      const gaps = await crossLabGaps(deps.sqlite(), scope);
      const { crossLabGapsExcel, crossLabGapsFilename } = await import("./crossLabMenuExcel");
      sendXlsx(res, await crossLabGapsExcel(gaps), crossLabGapsFilename(gaps));
    } catch (err) { failed(res, "verification-gaps.xlsx", err); }
  });
}
