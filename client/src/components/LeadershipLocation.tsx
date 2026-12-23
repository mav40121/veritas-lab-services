// A health system's leadership location (server/leadershipLocation.ts, Michael 2026-12-23): the banner every page in it shows,
// and the notice that stands in for any module page, since no module runs there (shared/leadershipLocation.ts).
import { Link } from "wouter";
import { FolderLock } from "lucide-react";
import { useAuth } from "@/components/AuthContext";
import { useMemberships } from "@/hooks/useMemberships";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { Button } from "@/components/ui/button";
import { LEADERSHIP_NOT_A_LAB } from "@shared/leadershipLocation";

/** The leadership membership for a lab id, if that lab is one. */
export function useLeadershipLab(labId: number | null) {
  const { data: memberships } = useMemberships();
  return labId ? memberships?.find((m) => m.labId === labId && m.isLeadership) ?? null : null;
}

export function LeadershipLocationBanner({ urlLabId }: { urlLabId: number | null }) {
  const { isLoggedIn } = useAuth();
  const activeLabId = useActiveLabId();
  const lab = useLeadershipLab(urlLabId ?? activeLabId ?? null);
  if (!isLoggedIn || !lab) return null;
  return (
    <div role="status" data-testid="leadership-location-banner"
      className="bg-sky-50 dark:bg-sky-950/50 border-b border-sky-300 dark:border-sky-800 px-4 py-2 text-center">
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sky-900 dark:text-sky-100 text-sm font-medium">
        <FolderLock size={15} className="shrink-0" />
        <span>Leadership location{lab.organizationName ? ` for ${lab.organizationName}` : ""}: files shared between your system's leadership and Veritas Lab Services. Not a laboratory record, and the facility labs can't see it.</span>
        <Link href={`/labs/${lab.labId}/shared-files`} className="underline" data-testid="leadership-banner-files">Shared files</Link>
        <Link href={`/labs/${lab.labId}/members`} className="underline" data-testid="leadership-banner-members">Members</Link>
      </div>
    </div>
  );
}

export function LeadershipNotice({ labId }: { labId: number }) {
  return (
    <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-4" data-testid="leadership-notice">
      <FolderLock className="mx-auto text-sky-700 dark:text-sky-300" size={36} />
      <h1 className="text-xl font-semibold">Not available in a leadership location</h1>
      <p className="text-sm text-muted-foreground">{LEADERSHIP_NOT_A_LAB}</p>
      <div className="flex justify-center gap-3">
        <Button asChild><Link href={`/labs/${labId}/shared-files`}>Open Shared files</Link></Button>
        <Button asChild variant="outline"><Link href={`/labs/${labId}/members`}>Members</Link></Button>
      </div>
    </div>
  );
}
