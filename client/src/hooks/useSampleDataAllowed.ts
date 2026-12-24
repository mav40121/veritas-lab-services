import { useMemberships } from "@/hooks/useMemberships";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { pickCurrentMembership } from "@/lib/currentLab";
import { sampleDataAllowed } from "@/lib/sampleData";

/** Whether the active lab's study forms show their sample data button (client/src/lib/sampleData.ts). Same active-lab
 * reading as PracticeLabBanner and DemoLabBanner; nothing until the memberships have loaded. */
export function useSampleDataAllowed(): boolean {
  const activeLabId = useActiveLabId();
  const { data: memberships } = useMemberships();
  const active = activeLabId ? memberships?.find((m) => m.labId === activeLabId) : (pickCurrentMembership(memberships, null) ?? undefined);
  return sampleDataAllowed(active);
}
