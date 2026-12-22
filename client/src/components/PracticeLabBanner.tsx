import { GraduationCap } from "lucide-react";
import { useAuth } from "./AuthContext";
import { useMemberships } from "@/hooks/useMemberships";
import { pickCurrentMembership } from "@/lib/currentLab";
import { useActiveLabId } from "@/hooks/useActiveLabId";

// A system's practice lab (server/practiceLab.ts, Michael Q107 = 1, 2026-12-22): a band on every page while it is the
// active lab, so nobody mistakes what they build here for a laboratory record. Same active-lab resolution as
// DemoLabBanner. No em dashes, per the house style.
export function PracticeLabBanner() {
  const { isLoggedIn } = useAuth();
  const activeLabId = useActiveLabId();
  const { data: memberships } = useMemberships();
  if (!isLoggedIn) return null;
  const active = activeLabId
    ? memberships?.find((m) => m.labId === activeLabId)
    : (pickCurrentMembership(memberships, null) ?? undefined);
  if (!active?.isPractice) return null;
  return (
    <div role="status" data-testid="practice-lab-banner"
      className="bg-amber-50 dark:bg-amber-950/50 border-b border-amber-300 dark:border-amber-800 px-4 py-2 text-center">
      <div className="flex items-center justify-center gap-2 text-amber-900 dark:text-amber-100 text-sm font-medium">
        <GraduationCap size={15} className="shrink-0" />
        <span>Practice lab. Try anything here: nothing is a laboratory record, no email goes out, and it stays out of your system's reports.</span>
      </div>
    </div>
  );
}
