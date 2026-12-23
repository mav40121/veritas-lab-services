import { useEffect } from "react";
import { useLocation } from "wouter";
import { useMemberships } from "@/hooks/useMemberships";
import { isLoggedIn as authIsLoggedIn, setActiveLabId, getPersistedActiveLabId } from "@/lib/auth";
import { defaultMembership } from "@/lib/currentLab";

// Wraps a legacy unprefixed workspace route (e.g. /dashboard,
// /veritapolicy-app, /study/:id/results) and redirects to its lab-scoped
// form (/labs/:labId/<same>) once memberships load. Pass-through when:
//   - user is not logged in (page itself handles login redirect)
//   - memberships query is still loading
//   - user has zero memberships (onboarding case, no lab to redirect to)
//   - current URL is already lab-scoped (defensive; shouldn't reach here)
//
// The destination lab is the lab the user was last in, if still theirs (BUG-041),
// else the user's primary membership (the /api/labs/me
// response is server-side ordered: is_primary_lab DESC, id ASC), which
// matches users.default_lab_id from Phase 1 backfill.
//
// 2026-06-08 (compliance tiles fix): added optional `appPath` prop.
// When provided, the redirect target is /labs/:id{appPath} instead of
// /labs/:id{currentLocation}. Needed because most compliance modules
// have a marketing path (/veritascan) and an app path with a different
// shape (/labs/:id/veritascan-app). Verbatim prepend would land on a
// 404. Operations and the three already-wrapped compliance modules
// (/veritacheck, /veritastock, /veritaresponse) don't pass appPath
// and retain prior behavior.
export function LegacyWorkspaceRedirect({ children, appPath }: { children: React.ReactNode; appPath?: string }) {
  const [location, setLocation] = useLocation();
  const loggedIn = authIsLoggedIn();
  const { data: memberships, isLoading } = useMemberships();
  const onLegacyPath = loggedIn && !location.startsWith("/labs/");

  const willRedirect =
    onLegacyPath && !isLoading && !!memberships && memberships.length > 0;

  useEffect(() => {
    if (!willRedirect) return;
    // BUG-041: stay in the lab the user was last in (remembered by NavBar on
    // every /labs/:id page and by the switcher) when it is still in their lab
    // list; fall back to the primary membership. Going straight to the primary
    // moved a user out of a Veritas-support or org-access lab on every module
    // switch from the VeritaAssure menu, whose links have no lab in them.
    const remembered = getPersistedActiveLabId();
    // 2026-12-23: else the default membership, never a system's practice lab while a real lab is in the list.
    const target = memberships!.find((m) => m.labId === remembered) ?? defaultMembership(memberships)!;
    // Persist the resolved lab so authHeaders() on any later un-prefixed page
    // carries X-Active-Lab-Id instead of leaving the server to pick a default.
    // A single-membership seat user never opens the LabSwitcher, so without
    // this the persisted fallback stays empty and requests go out lab-less.
    setActiveLabId(target.labId);
    const dest = appPath ?? location;
    // Keep the query string and hash (2026-11-03): wouter's location is the path only, so a link such as the
    // verification workbook's Run button (/veritacheck?studyType=...&verificationId=...) or VeritaMap's correlation
    // link landed on /labs/:id/veritacheck with its settings gone.
    const search = dest.includes("?") ? "" : window.location.search;
    setLocation(`/labs/${target.labId}${dest}${search}${window.location.hash}`);
  }, [willRedirect, memberships, location, setLocation, appPath]);

  // Hold the un-prefixed child until the active lab is known. Rendering the
  // bare page while memberships are still loading fires lab-less API calls
  // that the server resolves to the WRONG lab (2026-08-24 Lisa report: a
  // Milford seat user saw Michaels Lab studies on bare /dashboard). Hold only
  // while the query is in flight or a redirect is imminent; fall through to
  // render when logged out (page owns its auth), already on a /labs/:id URL,
  // on zero memberships (onboarding), OR when the query errored (memberships
  // undefined but settled) so an error never blanks the page.
  if (onLegacyPath && isLoading) return null;
  if (willRedirect) return null;
  return <>{children}</>;
}
