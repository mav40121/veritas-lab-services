import { useMemberships } from "@/hooks/useMemberships";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { pickCurrentMembership } from "@/lib/currentLab";

/**
 * B17: the modules hidden for this person in the lab they're working in (the URL's lab, else the remembered one), as
 * GET /api/labs/me gives them (shared/moduleVisibility.ts). Empty when signed out, and for the lab's owner and admins.
 */
export function useHiddenModules(): Set<string> {
  const { data: memberships } = useMemberships();
  const activeLabId = useActiveLabId();
  return new Set(pickCurrentMembership(memberships, activeLabId)?.hiddenModules ?? []);
}
