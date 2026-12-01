import { useMemberships } from "@/hooks/useMemberships";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { pickCurrentMembership } from "@/lib/currentLab";

/**
 * B17: whether this person may change VeritaDC documents and manuals in a given manual, in the lab they're working in
 * (shared/dcManualLimit.ts). Everyone without a limit (owners, admins, editors with every manual) may change any; a limited
 * editor only inside the chosen manuals and their sub-manuals, never a document with no manual. The server refuses the rest
 * either way; this only keeps the screens from offering it.
 */
export function useDcManualLimit(): { limited: boolean; allows: (manualId: number | null | undefined) => boolean } {
  const { data: memberships } = useMemberships();
  const activeLabId = useActiveLabId();
  const ids = pickCurrentMembership(memberships, activeLabId)?.dcManualLimit ?? null;
  if (!ids) return { limited: false, allows: () => true };
  const set = new Set(ids);
  return { limited: true, allows: (manualId) => manualId != null && set.has(Number(manualId)) };
}
