import { Fragment } from "react";
import { Link, useLocation } from "wouter";
import { useMemberships, type Membership } from "@/hooks/useMemberships";
import { groupMembershipsByOrg, hasOrgGrouping } from "@/lib/orgGrouping";
import { useActiveLabId, withLabPrefix } from "@/hooks/useActiveLabId";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { setActiveLabId } from "@/lib/auth";
import { defaultMembership, pickCurrentMembership } from "@/lib/currentLab";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ChevronDown, Building2, Check, Users, Gauge, FolderOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { isSingleSiteDemo, SINGLE_SITE_DEMO_NAME } from "@/lib/host";

function labLabel(m: Membership): string {
  return m.labName || m.cliaNumber || `Lab #${m.labId}`;
}

// Wave A6: parse the CLIA cert active-through date into a display label
// + days-remaining (informational, never gates). Treats anything within
// 30 days (or already past) as "warn" for a soft amber chip. Returns
// null when the lab has no cert on file or the value is unparseable so
// the dropdown row falls back to the plain "CLIA {number}" line.
export function cliaCertDisplay(dateStr: string | null | undefined): {
  ymd: string;
  daysRemaining: number;
  warn: boolean;
  expired: boolean;
} | null {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  // Date-only diff so a cert with a 23:59 timestamp doesn't read as
  // "expires today" when local clock is 00:01 the next morning.
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  return {
    ymd: target.toISOString().slice(0, 10),
    daysRemaining: days,
    warn: days <= 30,
    expired: days < 0,
  };
}

// When two labs share a long shared prefix (e.g. both start with
// "UMass Memorial Health - Milford Regional Medical Center"), the
// truncated chip + dropdown row visually collapse to the same string.
// Compute a short distinguishing suffix per lab: the tail portion that
// differs from the longest shared prefix across the user's memberships.
// Returns "" if no useful distinguishing tail exists (single lab, or
// all names already short and unique).
function distinguishingSuffix(target: Membership, all: Membership[]): string {
  if (all.length < 2) return "";
  const targetName = labLabel(target);
  const siblings = all.filter(m => m.labId !== target.labId).map(labLabel);
  if (siblings.length === 0) return "";
  // Find longest common prefix between target and ANY sibling.
  let maxShared = 0;
  for (const sib of siblings) {
    const lim = Math.min(targetName.length, sib.length);
    let i = 0;
    while (i < lim && targetName[i] === sib[i]) i++;
    if (i > maxShared) maxShared = i;
  }
  // Only surface a suffix when the shared prefix is long enough that
  // truncation would actually hide the distinguishing part (>20 chars).
  if (maxShared < 20) return "";
  // Trim leading separators ("- ", " - ", "—", " | ", etc.) from the tail.
  return targetName.slice(maxShared).replace(/^[\s\-—|·:,]+/, "").trim();
}

// Shared switch hook. Returns the user's memberships, the current active
// lab, and a switchTo(m) function. Used by both LabSwitcher (desktop
// dropdown) and LabSwitcherMobile (drawer list section). Returns null
// when the switcher should not render (no memberships, or only one).
function useLabSwitcherState() {
  const { data: memberships } = useMemberships();
  const activeLabId = useActiveLabId();
  const [location, setLocation] = useLocation();

  if (!memberships || memberships.length === 0) return null;
  if (memberships.length === 1) return null;

  // BUG-041: on a page with no lab in its URL, show the lab the user was last in, not the primary.
  const current = pickCurrentMembership(memberships, activeLabId)!;

  const switchTo = async (m: Membership) => {
    if (m.labId === current.labId) return;
    // BUG-041: remember the chosen lab even when the server cannot make it the
    // default (403 for a Veritas-support or org-access lab with no membership),
    // so pages with no lab in their URL keep showing and using it.
    setActiveLabId(m.labId);
    try {
      await apiRequest("POST", "/api/labs/me/default", { labId: m.labId });
    } catch {}
    // Refetch memberships + auth/me and AWAIT them before navigating, so the
    // new active lab is fully settled first. These power:
    //   - isPrimaryLab, which is how the active lab is resolved on any page
    //     whose URL has no /labs/:id prefix (public/marketing pages, where the
    //     switch does not rewrite the URL), and
    //   - isSeatUser / seatPermissions, which the read-only resolver
    //     (useIsReadOnly) reads (see SCAHC Clarence Wesley trash button
    //     regression 2026-05-28).
    // Previously these were fire-and-forget invalidations, so the FIRST nav
    // click right after a switch resolved its lab id from the stale memberships
    // cache (current = the old isPrimaryLab), landed on the previous lab, and
    // errored; the second click worked once the refetch had landed. Awaiting
    // the refetch closes that race.
    await Promise.all([
      queryClient.refetchQueries({ queryKey: ["/api/labs/me"] }),
      queryClient.refetchQueries({ queryKey: ["/api/auth/me"] }),
    ]);
    // Cross-lab data-bleed fix (2026-07-31): the query cache runs
    // staleTime: Infinity (see lib/queryClient.ts), so any query cached for
    // the lab we are leaving is served forever until its key changes. Lab-
    // scoped pages key on the /labs/:id URL and refetch naturally, but
    // queries whose lab is resolved SERVER-side from a non-lab-scoped key
    // (/api/account/settings, /api/studies, dashboard tiles, etc.) keep
    // showing the PREVIOUS lab's data after a switch. Evict every cached
    // query EXCEPT the two identity queries we just refreshed (they power the
    // switcher's `current` + the read-only resolver and must survive the
    // navigation), so nothing can render stale cross-lab data.
    queryClient.removeQueries({
      predicate: (q) => {
        const k = q.queryKey?.[0];
        return k !== "/api/labs/me" && k !== "/api/auth/me";
      },
    });
    setLocation(withLabPrefix(location, m.labId));
  };

  return { memberships, current, switchTo };
}

export function LabSwitcher() {
  // Hooks called unconditionally (before any early return) to keep hook order
  // stable; the single-site flag is constant for the page lifetime.
  const state = useLabSwitcherState();
  const { data: allMemberships } = useMemberships();
  const soloActiveLabId = useActiveLabId();
  // Single-site demo mode: show one static, non-switching site chip.
  if (isSingleSiteDemo()) {
    return (
      <div
        className="hidden sm:flex items-center gap-1.5 max-w-[220px] rounded-md border px-3 h-8 text-xs font-medium"
        title={`Active site: ${SINGLE_SITE_DEMO_NAME}`}
      >
        <Building2 size={13} className="text-primary shrink-0" />
        <span className="truncate">{SINGLE_SITE_DEMO_NAME}</span>
      </div>
    );
  }
  if (!state) {
    // useLabSwitcherState returns null when there is nothing to switch BETWEEN
    // (zero or one membership). For a single-membership user, still show a
    // static, non-switching chip with the active lab name + CLIA so the header
    // is never ambiguous. Before this, a single-membership seat user saw NO lab
    // name at all and could not tell which lab they were viewing (2026-08-24
    // Lisa: "Are you in Milford or Michael lab?").
    const solo =
      allMemberships && allMemberships.length === 1
        ? allMemberships[0]
        : allMemberships?.find((m) => m.labId === soloActiveLabId) ?? null;
    if (!solo) return null;
    return (
      <div
        className="hidden sm:flex items-center gap-1.5 max-w-[220px] rounded-md border px-3 h-8 text-xs font-medium"
        title={`Active lab: ${labLabel(solo)}${solo.cliaNumber ? ` / CLIA ${solo.cliaNumber}` : ""}`}
      >
        <Building2 size={13} className="text-primary shrink-0" />
        <span className="truncate">{labLabel(solo)}</span>
      </div>
    );
  }
  const { memberships, current, switchTo } = state;

  const currentSuffix = distinguishingSuffix(current, memberships);
  const groups = groupMembershipsByOrg(memberships);
  const showOrgHeaders = hasOrgGrouping(groups);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* Visible down to the `sm` (640px) width, not `lg` (1024px). Browser
            zoom shrinks the effective viewport width, and at ~150% zoom on a
            common laptop the width drops below 1024px; a multi-lab owner would
            then lose the switcher off the top bar and assume they had to sign
            out and back in to change sites (Mike Hiltunen, MedStar, 2026-09-10).
            The switcher is core navigation for multi-lab users, so it stays on
            the bar across realistic zoom; true phones (<640px) still get the
            in-drawer LabSwitcherMobile. */}
        <Button
          variant="outline"
          size="sm"
          className="hidden sm:flex gap-1.5 max-w-[200px]"
          data-testid="lab-switcher"
          title={`Active lab: ${labLabel(current)}${current.cliaNumber ? ` / CLIA ${current.cliaNumber}` : ""}`}
        >
          <Building2 size={13} className="text-primary shrink-0" />
          {currentSuffix ? (
            // Show the distinguishing tail as a bold badge so the truncated
            // shared prefix never collapses two labs into the same visible
            // label (parking-lot #34).
            <span className="flex items-center gap-1.5 min-w-0">
              <span className="truncate text-xs text-muted-foreground">{labLabel(current).slice(0, Math.max(0, labLabel(current).length - currentSuffix.length))}</span>
              <span className="text-xs font-semibold text-foreground shrink-0">{currentSuffix}</span>
            </span>
          ) : (
            <span className="truncate text-xs font-medium">{labLabel(current)}</span>
          )}
          <ChevronDown size={12} className="shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel className="text-xs text-muted-foreground font-normal">
          Switch lab
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {groups.map(g => (
          <Fragment key={g.orgId ?? "ungrouped"}>
            {showOrgHeaders && (
              <DropdownMenuLabel className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
                {g.orgId != null ? (
                  <>
                    <Building2 size={12} className="text-primary shrink-0" />
                    <span className="truncate">{g.orgName || "System"}</span>
                  </>
                ) : (
                  "Other labs"
                )}
              </DropdownMenuLabel>
            )}
            {/* Per-system overview: a system's readiness roll-up belongs to that
                system, so the "Network overview" entry lives inside each org's
                section (not as one global entry). Opens the readiness command
                center filtered to this org, routed through one of its labs so
                useActiveLabId resolves. Standalone "Other labs" (no org) get no
                system overview. */}
            {g.orgId != null && g.labs.length > 0 && (
              <DropdownMenuItem asChild>
                <Link href={`/labs/${defaultMembership(g.labs)!.labId}/readiness?org=${g.orgId}`} className="flex items-center gap-2 py-1.5 pl-6 cursor-pointer">
                  <Gauge size={13} className="text-primary shrink-0" />
                  <span className="text-xs font-medium">Network overview</span>
                </Link>
              </DropdownMenuItem>
            )}
            {g.orgId != null && g.labs.length > 0 && (
              <DropdownMenuItem asChild>
                <Link href={`/labs/${defaultMembership(g.labs)!.labId}/repository`} className="flex items-center gap-2 py-1.5 pl-6 cursor-pointer">
                  <FolderOpen size={13} className="text-primary shrink-0" />
                  <span className="text-xs font-medium">Shared documents</span>
                </Link>
              </DropdownMenuItem>
            )}
            {g.labs.map(m => {
          const isCurrent = m.labId === current.labId;
          const suffix = distinguishingSuffix(m, memberships);
          return (
            <DropdownMenuItem
              key={m.membershipId}
              onClick={() => switchTo(m)}
              className={cn("flex items-start gap-2 py-2 cursor-pointer", isCurrent && "bg-secondary")}
              title={labLabel(m)}
            >
              <Check size={14} className={cn("mt-0.5 shrink-0", isCurrent ? "text-primary" : "text-transparent")} />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium truncate">
                  {labLabel(m)}
                  {suffix && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-primary/10 text-primary align-middle">
                      {suffix}
                    </span>
                  )}
                  {m.isRepository && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 align-middle">
                      Library
                    </span>
                  )}
                  {m.isPractice && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" data-testid="lab-practice-badge">
                      Practice
                    </span>
                  )}
                  {m.isLeadership && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300" data-testid="lab-leadership-badge">
                      Leadership
                    </span>
                  )}
                </div>
                <div className="text-xs text-muted-foreground flex items-center gap-1 flex-wrap">
                  <span>{m.isLeadership ? "Shared files, not a laboratory" : m.cliaNumber ? `CLIA ${m.cliaNumber}` : "CLIA not set"}</span>
                  {(() => {
                    const cert = cliaCertDisplay(m.cliaCertExpirationDate);
                    if (!cert) return null;
                    return (
                      <span
                        className={cn(
                          "inline-flex items-center px-1 py-0.5 rounded text-[10px] font-medium",
                          cert.warn
                            ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                            : "bg-muted text-foreground"
                        )}
                        title={
                          cert.expired
                            ? `CLIA cert expiration date on file is ${cert.ymd} (${Math.abs(cert.daysRemaining)} day${Math.abs(cert.daysRemaining) === 1 ? "" : "s"} ago). Informational only: modules are not gated on cert renewal.`
                            : `CLIA cert active through ${cert.ymd} (${cert.daysRemaining} day${cert.daysRemaining === 1 ? "" : "s"} remaining). Informational only.`
                        }
                      >
                        {cert.expired ? `CLIA expired ${cert.ymd}` : `active through ${cert.ymd}`}
                      </span>
                    );
                  })()}
                  {m.primaryRegime === "NYS-CLEP" && (
                    <span
                      className="inline-flex items-center px-1 py-0.5 rounded text-[10px] font-medium bg-blue-500/10 text-blue-700 dark:text-blue-400"
                      title="This lab operates under New York State DOH / CLEP jurisdiction (10 NYCRR Part 58), in addition to its national accreditor."
                    >
                      NYS DOH / CLEP{m.accreditationTjc ? " + TJC" : m.accreditationCap ? " + CAP" : m.accreditationCola ? " + COLA" : ""}
                    </span>
                  )}
                  {m.role && m.role !== "owner" && (
                    <span className="inline-flex items-center px-1 py-0.5 rounded bg-muted text-[10px] font-medium text-foreground">{m.role}</span>
                  )}
                  {m.isPrimaryLab && (
                    <span className="inline-flex items-center px-1 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-[10px] font-medium">primary</span>
                  )}
                </div>
              </div>
            </DropdownMenuItem>
          );
            })}
          </Fragment>
        ))}
        {(current.role === "owner" || current.role === "admin") && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link href={`/labs/${current.labId}/members`} className="flex items-center gap-2 py-2 cursor-pointer">
                <Users size={14} className="text-primary shrink-0" />
                <span className="text-sm">Manage members</span>
              </Link>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Mobile variant: inline list section meant to live inside the NavBar
// hamburger drawer. Same switchTo logic as the desktop dropdown, but
// rendered as full-width tappable rows because the mobile drawer
// already has its own scroll container. Calls onAfterSwitch() after
// switchTo() so the parent NavBar can close the drawer.
//
// Renders null when the user has fewer than 2 memberships, identical
// to the desktop variant.
export function LabSwitcherMobile({ onAfterSwitch }: { onAfterSwitch?: () => void }) {
  const state = useLabSwitcherState();
  // Single-site demo mode: one static site, no switching.
  if (isSingleSiteDemo()) {
    return (
      <div className="px-1 py-2 border-t border-border mt-2">
        <div className="px-2 pb-1.5 flex items-center gap-1.5">
          <Building2 size={13} className="text-primary shrink-0" />
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold">Site</span>
        </div>
        <div className="px-3 py-2 text-sm font-medium">{SINGLE_SITE_DEMO_NAME}</div>
      </div>
    );
  }
  if (!state) return null;
  const { memberships, current, switchTo } = state;
  const groups = groupMembershipsByOrg(memberships);
  const showOrgHeaders = hasOrgGrouping(groups);

  return (
    <div className="px-1 py-2 border-t border-border mt-2">
      <div className="px-2 pb-1.5 flex items-center gap-1.5">
        <Building2 size={13} className="text-primary shrink-0" />
        <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold">Switch lab</span>
      </div>
      <div className="flex flex-col">
        {groups.map(g => (
          <Fragment key={g.orgId ?? "ungrouped"}>
            {showOrgHeaders && (
              <div className="px-3 pt-2 pb-1 flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
                {g.orgId != null ? (
                  <>
                    <Building2 size={12} className="text-primary shrink-0" />
                    <span className="truncate">{g.orgName || "System"}</span>
                  </>
                ) : (
                  "Other labs"
                )}
              </div>
            )}
            {/* Per-system overview inside each org section (mobile parity). */}
            {g.orgId != null && g.labs.length > 0 && (
              <Link
                href={`/labs/${defaultMembership(g.labs)!.labId}/readiness?org=${g.orgId}`}
                onClick={() => onAfterSwitch?.()}
                className="flex items-center gap-2 px-3 py-1.5 pl-6 rounded-md text-left hover:bg-secondary transition-colors"
              >
                <Gauge size={13} className="text-primary shrink-0" />
                <span className="text-xs font-medium">Network overview</span>
              </Link>
            )}
            {g.orgId != null && g.labs.length > 0 && (
              <Link
                href={`/labs/${defaultMembership(g.labs)!.labId}/repository`}
                onClick={() => onAfterSwitch?.()}
                className="flex items-center gap-2 px-3 py-1.5 pl-6 rounded-md text-left hover:bg-secondary transition-colors"
              >
                <FolderOpen size={13} className="text-primary shrink-0" />
                <span className="text-xs font-medium">Shared documents</span>
              </Link>
            )}
            {g.labs.map(m => {
          const isCurrent = m.labId === current.labId;
          const suffix = distinguishingSuffix(m, memberships);
          const cert = cliaCertDisplay(m.cliaCertExpirationDate);
          return (
            <button
              key={m.membershipId}
              type="button"
              onClick={async () => {
                await switchTo(m);
                onAfterSwitch?.();
              }}
              className={cn(
                "flex items-start gap-2 px-3 py-2 rounded-md text-left hover:bg-secondary transition-colors",
                isCurrent && "bg-secondary"
              )}
            >
              <Check size={14} className={cn("mt-1 shrink-0", isCurrent ? "text-primary" : "text-transparent")} />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium truncate">
                  {labLabel(m)}
                  {suffix && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-primary/10 text-primary align-middle">
                      {suffix}
                    </span>
                  )}
                  {m.isRepository && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 align-middle">
                      Library
                    </span>
                  )}
                  {m.isPractice && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" data-testid="lab-practice-badge">
                      Practice
                    </span>
                  )}
                  {m.isLeadership && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300" data-testid="lab-leadership-badge">
                      Leadership
                    </span>
                  )}
                </div>
                <div className="text-xs text-muted-foreground flex items-center gap-1 flex-wrap mt-0.5">
                  <span>{m.isLeadership ? "Shared files, not a laboratory" : m.cliaNumber ? `CLIA ${m.cliaNumber}` : "CLIA not set"}</span>
                  {cert && (
                    <span
                      className={cn(
                        "inline-flex items-center px-1 py-0.5 rounded text-[10px] font-medium",
                        cert.warn
                          ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                          : "bg-muted text-foreground"
                      )}
                    >
                      {cert.expired ? `CLIA expired ${cert.ymd}` : `active through ${cert.ymd}`}
                    </span>
                  )}
                  {m.primaryRegime === "NYS-CLEP" && (
                    <span
                      className="inline-flex items-center px-1 py-0.5 rounded text-[10px] font-medium bg-blue-500/10 text-blue-700 dark:text-blue-400"
                      title="This lab operates under New York State DOH / CLEP jurisdiction (10 NYCRR Part 58), in addition to its national accreditor."
                    >
                      NYS DOH / CLEP{m.accreditationTjc ? " + TJC" : m.accreditationCap ? " + CAP" : m.accreditationCola ? " + COLA" : ""}
                    </span>
                  )}
                  {m.role && m.role !== "owner" && (
                    <span className="inline-flex items-center px-1 py-0.5 rounded bg-muted text-[10px] font-medium text-foreground">{m.role}</span>
                  )}
                  {m.isPrimaryLab && (
                    <span className="inline-flex items-center px-1 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 text-[10px] font-medium">primary</span>
                  )}
                </div>
              </div>
            </button>
          );
            })}
          </Fragment>
        ))}
      </div>
    </div>
  );
}
