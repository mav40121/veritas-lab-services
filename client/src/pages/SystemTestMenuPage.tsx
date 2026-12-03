// The test menu and the missing verification studies across a system's laboratories (B23, 2026-12-03): reached from the
// Inspection Readiness roll-up, for a system's owner or admin only (the server refuses anyone else; server/crossLabMenu.ts).
// Both views read exactly the laboratories of the reader's roll-up, as the open findings list does. The group, laboratory,
// analyzer and test filters are applied by the server, so the Excel download holds what the screen shows. Read only: a row
// opens its laboratory's own VeritaMap or Coverage page, where that laboratory's own rules apply.
import { useEffect, useState } from "react";
import { Link, useSearch } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/components/AuthContext";
import { API_BASE, responseErrorText } from "@/lib/queryClient";
import { authHeaders } from "@/lib/auth";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ArrowLeft, ClipboardX, Download, FlaskConical, Lock } from "lucide-react";

type View = "menu" | "missing";
interface Lab { lab_id: number; lab_name: string; clia_number: string | null; organization_id: number | null; organization_name: string | null; groups: string[] }
interface Group { id: number; name: string; kind: string; lab_ids: number[] }
interface Filter { organizationId: number | null; group: "all" | "none" | number; labId: number | null; analyzer: string; test: string }
interface MenuRow { lab_id: number; lab_name: string; clia_number: string | null; groups: string[]; analyzer: string; test: string; specialty: string; complexity: string }
interface Menu {
  labs: Lab[]; groups: Group[]; filter: Filter; totals: { labs: number; analyzers: number; tests: number; rows: number };
  by_test: { test: string; labs: number; analyzers: number; models: { analyzer_model: string; labs: number; analyzers: number }[] }[];
  by_lab: { lab_id: number; lab_name: string; has_menu: boolean; analyzers: number; tests: number }[]; rows: MenuRow[];
}
type GapStatus = "overdue" | "missing" | "review";
interface GapRow { lab_id: number; lab_name: string; clia_number: string | null; groups: string[]; requirement: "cal_ver" | "method_comparison"; analyzer: string; test: string; specialty: string; status: GapStatus; reason: string; due_on: string | null }
interface Gaps {
  labs: Lab[]; groups: Group[]; filter: Filter; totals: { labs: number; missing: number; overdue: number; review: number; rows: number };
  by_lab: { lab_id: number; lab_name: string; has_map: boolean; missing: number; overdue: number; review: number }[]; rows: GapRow[];
}

const SHOW_FIRST = 300;
const SHOW_TESTS = 25;
const selectCls = "h-9 rounded-md border border-input bg-background px-2 text-sm max-w-full";
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const STATUS_LABEL: Record<GapStatus, string> = { overdue: "Overdue", missing: "Missing", review: "To review" };
const STATUS_CLS: Record<GapStatus, string> = {
  overdue: "text-red-700 dark:text-red-300 font-semibold",
  missing: "text-red-700 dark:text-red-300 font-semibold",
  review: "text-amber-700 dark:text-amber-300 font-medium",
};
const REQUIREMENT_LABEL = { cal_ver: "Calibration verification / linearity", method_comparison: "Method comparison" } as const;

class Refused extends Error {}
async function getJson(path: string) {
  const r = await fetch(`${API_BASE}${path}`, { headers: authHeaders() });
  if (r.status === 403) throw new Refused(await responseErrorText(r, "This list is for the owner or an admin of a system of laboratories."));
  if (!r.ok) throw new Error(await responseErrorText(r, "Couldn't load this list."));
  return r.json();
}

function useSettled(value: string, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export default function SystemTestMenuPage() {
  const { isLoggedIn } = useAuth();
  const activeLabId = useActiveLabId();
  const { toast } = useToast();
  const params = new URLSearchParams(useSearch());
  const orgParam = Number(params.get("org"));
  const organizationId = Number.isInteger(orgParam) && orgParam > 0 ? orgParam : null;
  const [view, setView] = useState<View>(params.get("view") === "missing" ? "missing" : "menu");
  const [group, setGroup] = useState<string>(params.get("group") === "none" ? "none" : Number(params.get("group")) > 0 ? String(Number(params.get("group"))) : "all");
  const [labId, setLabId] = useState("");
  const [analyzer, setAnalyzer] = useState("");
  const [test, setTest] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [allTests, setAllTests] = useState(false);
  const [busy, setBusy] = useState(false);
  const settledAnalyzer = useSettled(analyzer), settledTest = useSettled(test);

  const query = new URLSearchParams([
    ...(organizationId != null ? [["organizationId", String(organizationId)]] : []),
    ...(group !== "all" ? [["group", group]] : []),
    ...(labId ? [["labId", labId]] : []),
    ...(settledAnalyzer.trim() ? [["analyzer", settledAnalyzer.trim()]] : []),
    ...(settledTest.trim() ? [["test", settledTest.trim()]] : []),
  ]).toString();
  const path = view === "menu" ? "/api/readiness/rollup/test-menu" : "/api/readiness/rollup/verification-gaps";
  const { data, error, isLoading, isFetching } = useQuery<Menu | Gaps>({
    queryKey: [path, query], enabled: isLoggedIn, retry: false, refetchOnMount: "always",
    // Keep the last answer on screen while a filter loads, but never the other view's.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey?.[0] === path ? prev : undefined),
    queryFn: () => getJson(`${path}${query ? `?${query}` : ""}`),
  });
  useEffect(() => { setShowAll(false); setAllTests(false); }, [path, query]);

  const back = `/labs/${activeLabId}/readiness${organizationId != null ? `?org=${organizationId}` : ""}`;
  if (!isLoggedIn) {
    return <div className="container max-w-2xl mx-auto py-12 px-4"><Card><CardContent className="py-10 text-center"><Lock className="mx-auto h-10 w-10 text-muted-foreground mb-3" /><h2 className="text-lg font-semibold mb-1">Sign in to view the test menu across labs</h2><Button asChild className="mt-3"><Link href="/login">Sign in</Link></Button></CardContent></Card></div>;
  }

  // A choice left over from another view (a group or lab outside this one) reads as all, as the server answers it.
  const groups = data?.groups || [];
  const labs = data?.labs || [];
  const noneCount = groups.length ? labs.filter((l) => !l.groups.length).length : 0;
  const effectiveGroup = group === "none" ? (noneCount > 0 ? "none" : "all") : groups.some((g) => String(g.id) === group) ? group : "all";
  const groupLabIds = effectiveGroup === "all" ? null : effectiveGroup === "none" ? new Set(labs.filter((l) => !l.groups.length).map((l) => l.lab_id)) : new Set(groups.find((g) => String(g.id) === effectiveGroup)?.lab_ids || []);
  const labOptions = groupLabIds ? labs.filter((l) => groupLabIds.has(l.lab_id)) : labs;
  const effectiveLab = labOptions.some((l) => String(l.lab_id) === labId) ? labId : "";
  const orgName = labs.find((l) => l.organization_name)?.organization_name;
  const filtered = effectiveGroup !== "all" || !!effectiveLab || !!settledAnalyzer.trim() || !!settledTest.trim();

  async function download() {
    setBusy(true);
    try {
      const r = await fetch(`${API_BASE}${path}.xlsx${query ? `?${query}` : ""}`, { headers: authHeaders() });
      if (!r.ok) { toast({ title: "The download didn't work", description: await responseErrorText(r, "Try again."), variant: "destructive" }); return; }
      const name = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") || "")?.[1] || (view === "menu" ? "VeritaMap_Test_Menu_Across_Laboratories.xlsx" : "VeritaCheck_Missing_Studies_Across_Laboratories.xlsx");
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } finally { setBusy(false); }
  }

  return (
    <div className="container max-w-6xl mx-auto py-8 px-4">
      <div className="mb-5">
        <Button asChild size="sm" variant="ghost" className="-ml-2 mb-2" data-testid="crosslab-back"><Link href={back}><ArrowLeft className="h-4 w-4 mr-1.5" />Inspection Readiness</Link></Button>
        <div className="flex items-center gap-2">
          {view === "menu" ? <FlaskConical className="h-6 w-6 text-primary shrink-0" /> : <ClipboardX className="h-6 w-6 text-primary shrink-0" />}
          <h1 className="text-2xl font-bold">{view === "menu" ? "Test menu across labs" : "Missing verification studies across labs"}</h1>
        </div>
        <p className="text-sm text-muted-foreground mt-1">
          {view === "menu"
            ? "Every active test on every analyzer, from each lab's own VeritaMap®"
            : "What each lab's VeritaCheck® Coverage page says is missing, overdue or to review"}
          {data ? `, in the ${plural(labs.length, "laboratory", "laboratories")} of your readiness roll-up${orgName && organizationId != null ? ` (${orgName})` : ""}.` : "."} Open a lab to work in it.
        </p>
      </div>

      <div className="flex gap-1 mb-4 border-b overflow-x-auto [&>button]:shrink-0">
        {([["menu", "Test menu", FlaskConical], ["missing", "Missing studies", ClipboardX]] as const).map(([k, label, Icon]) => (
          <button key={k} type="button" onClick={() => setView(k)} data-testid={`crosslab-tab-${k}`} aria-pressed={view === k}
            className={`px-4 py-2 text-sm font-medium border-b-2 ${view === k ? "border-[#01696F] text-[#01696F] dark:text-teal-300 dark:border-teal-300" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            <Icon size={14} className="inline mr-1.5" />{label}
          </button>
        ))}
      </div>

      {isLoading && !data ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">Loading...</CardContent></Card>
      ) : error ? (
        <Card><CardContent className="py-10 text-center" data-testid={error instanceof Refused ? "crosslab-refused" : "crosslab-error"}><Lock className="mx-auto h-10 w-10 text-muted-foreground mb-3" /><p className="text-sm">{(error as Error).message}</p></CardContent></Card>
      ) : data ? (
        <>
          <div className="flex flex-wrap items-center gap-2 mb-4" data-testid="crosslab-filters">
            {groups.length > 0 && (
              <select aria-label="Lab group" className={selectCls} value={effectiveGroup} data-testid="crosslab-group" onChange={(e) => { setGroup(e.target.value); setLabId(""); }}>
                <option value="all">All labs ({labs.length})</option>
                {groups.map((g) => <option key={g.id} value={String(g.id)}>{g.name} ({g.lab_ids.length})</option>)}
                {noneCount > 0 && <option value="none">Not in a group ({noneCount})</option>}
              </select>
            )}
            <select aria-label="Laboratory" className={selectCls} value={effectiveLab} data-testid="crosslab-lab" onChange={(e) => setLabId(e.target.value)}>
              <option value="">{groupLabIds ? `Every lab in the group (${labOptions.length})` : `Every lab (${labs.length})`}</option>
              {labOptions.map((l) => <option key={l.lab_id} value={String(l.lab_id)}>{l.lab_name}</option>)}
            </select>
            <Input aria-label="Analyzer name" placeholder="Analyzer" value={analyzer} onChange={(e) => setAnalyzer(e.target.value)} className="h-9 w-full sm:w-44" data-testid="crosslab-analyzer" maxLength={80} />
            <Input aria-label="Test name" placeholder="Test" value={test} onChange={(e) => setTest(e.target.value)} className="h-9 w-full sm:w-44" data-testid="crosslab-test" maxLength={80} />
            <Button size="sm" variant="outline" className="sm:ml-auto" onClick={download} disabled={busy || isFetching} data-testid="crosslab-xlsx" data-fn="export"><Download size={14} className="mr-1.5" />{busy ? "Making..." : "Excel"}</Button>
          </div>
          {view === "menu" && "by_test" in data ? (
            <MenuView data={data} filtered={filtered} allTests={allTests} onAllTests={() => setAllTests(true)} showAll={showAll} onShowAll={() => setShowAll(true)} />
          ) : view === "missing" && "totals" in data && "missing" in data.totals ? (
            <GapsView data={data as Gaps} filtered={filtered} showAll={showAll} onShowAll={() => setShowAll(true)} />
          ) : (
            <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">Loading...</CardContent></Card>
          )}
        </>
      ) : null}
    </div>
  );
}

function NotSetUp({ names, what }: { names: string[]; what: string }) {
  if (!names.length) return null;
  return <p className="text-xs text-muted-foreground" data-testid="crosslab-not-set-up">{what}: {names.join(", ")}.</p>;
}

function MenuView({ data, filtered, allTests, onAllTests, showAll, onShowAll }: { data: Menu; filtered: boolean; allTests: boolean; onAllTests: () => void; showAll: boolean; onShowAll: () => void }) {
  const t = data.totals;
  const tests = allTests ? data.by_test : data.by_test.slice(0, SHOW_TESTS);
  return (
    <div className="space-y-4">
      <p className="text-sm" data-testid="crosslab-menu-summary">
        <b>{plural(t.tests, "test", "tests")}</b> on {plural(t.analyzers, "analyzer", "analyzers")} in {plural(t.labs, "lab", "labs")}{filtered ? " for these filters" : ""}.
      </p>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">By test</CardTitle><p className="text-xs text-muted-foreground">How many labs run each test, and on which analyzers.</p></CardHeader>
        <CardContent className="p-0">
          <div className="overflow-auto max-h-[50vh]">
            <table className="w-full text-sm" style={{ minWidth: 560 }}>
              <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b">
                <tr><th className="py-2.5 px-4">Test</th><th className="py-2.5 pr-4 text-center">Labs</th><th className="py-2.5 pr-4 text-center">Analyzers</th><th className="py-2.5 pr-4">On which analyzers</th></tr>
              </thead>
              <tbody data-testid="crosslab-by-test">
                {tests.length === 0 && <tr><td colSpan={4} className="py-8 text-center text-muted-foreground">No tests{filtered ? " for these filters" : " on these labs' VeritaMap®"}.</td></tr>}
                {tests.map((x) => (
                  <tr key={x.test} className="border-b border-border/50 last:border-b-0">
                    <td className="py-2 px-4 font-medium">{x.test}</td>
                    <td className="py-2 pr-4 text-center tabular-nums">{x.labs}</td>
                    <td className="py-2 pr-4 text-center tabular-nums">{x.analyzers}</td>
                    <td className="py-2 pr-4 text-xs">{x.models.map((m) => `${m.analyzer_model} (${plural(m.labs, "lab", "labs")})`).join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!allTests && data.by_test.length > SHOW_TESTS && (
            <div className="p-3 text-center border-t text-sm text-muted-foreground">Showing {SHOW_TESTS} of {data.by_test.length} tests. <Button size="sm" variant="outline" className="ml-2" onClick={onAllTests}>Show all</Button></div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">By lab and analyzer</CardTitle></CardHeader>
        <CardContent className="p-0">
          <div className="overflow-auto max-h-[70vh]">
            <table className="w-full text-sm" style={{ minWidth: 820 }}>
              <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b">
                <tr><th className="py-2.5 px-4">Lab</th><th className="py-2.5 pr-4">CLIA</th><th className="py-2.5 pr-4">Group or region</th><th className="py-2.5 pr-4">Analyzer</th><th className="py-2.5 pr-4">Test</th><th className="py-2.5 pr-4">Specialty</th><th className="py-2.5 pr-4">Complexity</th></tr>
              </thead>
              <tbody data-testid="crosslab-menu-rows">
                {data.rows.length === 0 && <tr><td colSpan={7} className="py-8 text-center text-muted-foreground">No tests{filtered ? " for these filters" : ""}.</td></tr>}
                {(showAll ? data.rows : data.rows.slice(0, SHOW_FIRST)).map((r, i) => (
                  <tr key={`${r.lab_id}-${r.analyzer}-${r.test}-${i}`} className="border-b border-border/50 last:border-b-0 hover:bg-muted/20">
                    <td className="py-2 px-4 font-medium"><Link href={`/labs/${r.lab_id}/veritamap-app/labwide`} className="hover:underline">{r.lab_name}</Link></td>
                    <td className="py-2 pr-4 text-xs whitespace-nowrap">{r.clia_number || "Not on file"}</td>
                    <td className="py-2 pr-4 text-xs">{r.groups.join(", ") || "-"}</td>
                    <td className="py-2 pr-4">{r.analyzer}</td>
                    <td className="py-2 pr-4">{r.test}</td>
                    <td className="py-2 pr-4 text-xs">{r.specialty}</td>
                    <td className="py-2 pr-4 text-xs">{r.complexity}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!showAll && data.rows.length > SHOW_FIRST && (
            <div className="p-3 text-center border-t text-sm text-muted-foreground">Showing the first {SHOW_FIRST} of {data.rows.length}. <Button size="sm" variant="outline" className="ml-2" onClick={onShowAll}>Show all</Button></div>
          )}
        </CardContent>
      </Card>
      <NotSetUp names={data.by_lab.filter((l) => !l.has_menu).map((l) => l.lab_name)} what="No test on the lab's VeritaMap® yet" />
    </div>
  );
}

function GapsView({ data, filtered, showAll, onShowAll }: { data: Gaps; filtered: boolean; showAll: boolean; onShowAll: () => void }) {
  const t = data.totals;
  const owing = data.by_lab.filter((l) => l.missing + l.overdue + l.review > 0);
  const tile = (n: number, label: string, cls: string, id: string) => (
    <div data-testid={id}><div className={`text-2xl font-bold tabular-nums ${n ? cls : ""}`}>{n}</div><div className="text-xs text-muted-foreground">{label}</div></div>
  );
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="py-4">
          <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
            {tile(t.missing, "missing", STATUS_CLS.missing, "crosslab-gaps-missing")}
            {tile(t.overdue, "overdue", STATUS_CLS.overdue, "crosslab-gaps-overdue")}
            {tile(t.review, "to review", STATUS_CLS.review, "crosslab-gaps-review")}
            {tile(t.labs, t.labs === 1 ? "lab owes a study" : "labs owe a study", "", "crosslab-gaps-labs")}
          </div>
          <p className="text-xs text-muted-foreground mt-3">
            Overdue: the last signed study's next due date has passed. Missing: nothing on file, the latest study failed, or it isn't signed. To review: a study for the test is on file for another analyzer.
            {filtered ? " Counts are for these filters." : " Each lab's numbers are its own Coverage page's."}
          </p>
        </CardContent>
      </Card>
      {owing.length > 1 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">By lab</CardTitle></CardHeader>
          <CardContent className="p-0">
            <div className="overflow-auto max-h-[40vh]">
              <table className="w-full text-sm" style={{ minWidth: 420 }}>
                <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b">
                  <tr><th className="py-2.5 px-4">Lab</th><th className="py-2.5 pr-4 text-center">Missing</th><th className="py-2.5 pr-4 text-center">Overdue</th><th className="py-2.5 pr-4 text-center">To review</th></tr>
                </thead>
                <tbody data-testid="crosslab-gaps-by-lab">
                  {owing.map((l) => (
                    <tr key={l.lab_id} className="border-b border-border/50 last:border-b-0">
                      <td className="py-2 px-4 font-medium"><Link href={`/labs/${l.lab_id}/veritacheck/coverage`} className="hover:underline">{l.lab_name}</Link></td>
                      <td className="py-2 pr-4 text-center tabular-nums">{l.missing}</td>
                      <td className="py-2 pr-4 text-center tabular-nums">{l.overdue}</td>
                      <td className="py-2 pr-4 text-center tabular-nums">{l.review}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardContent className="p-0">
          <div className="overflow-auto max-h-[70vh]">
            <table className="w-full text-sm" style={{ minWidth: 860 }}>
              <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-muted text-left text-xs text-muted-foreground border-b">
                <tr><th className="py-2.5 px-4">Lab</th><th className="py-2.5 pr-4">Analyzer</th><th className="py-2.5 pr-4">Test</th><th className="py-2.5 pr-4">Verification study</th><th className="py-2.5 pr-4">Status</th><th className="py-2.5 pr-4">What is missing or overdue</th></tr>
              </thead>
              <tbody data-testid="crosslab-gap-rows">
                {data.rows.length === 0 && <tr><td colSpan={6} className="py-8 text-center text-muted-foreground">Nothing missing or overdue{filtered ? " for these filters" : ""}.</td></tr>}
                {(showAll ? data.rows : data.rows.slice(0, SHOW_FIRST)).map((r, i) => (
                  <tr key={`${r.lab_id}-${r.requirement}-${r.analyzer}-${r.test}-${i}`} className="border-b border-border/50 last:border-b-0 hover:bg-muted/20">
                    <td className="py-2 px-4 font-medium"><Link href={`/labs/${r.lab_id}/veritacheck/coverage`} className="hover:underline">{r.lab_name}</Link></td>
                    <td className="py-2 pr-4">{r.analyzer}</td>
                    <td className="py-2 pr-4">{r.test}</td>
                    <td className="py-2 pr-4 text-xs">{REQUIREMENT_LABEL[r.requirement]}</td>
                    <td className={`py-2 pr-4 text-xs whitespace-nowrap ${STATUS_CLS[r.status]}`}>{STATUS_LABEL[r.status]}</td>
                    <td className="py-2 pr-4 text-xs">{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!showAll && data.rows.length > SHOW_FIRST && (
            <div className="p-3 text-center border-t text-sm text-muted-foreground">Showing the first {SHOW_FIRST} of {data.rows.length}. <Button size="sm" variant="outline" className="ml-2" onClick={onShowAll}>Show all</Button></div>
          )}
        </CardContent>
      </Card>
      <NotSetUp names={data.by_lab.filter((l) => !l.has_map).map((l) => l.lab_name)} what="No VeritaMap® yet, so nothing can be counted" />
    </div>
  );
}
