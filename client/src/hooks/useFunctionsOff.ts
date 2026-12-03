import { useMemberships } from "@/hooks/useMemberships";
import { useActiveLabId } from "@/hooks/useActiveLabId";
import { pickCurrentMembership } from "@/lib/currentLab";
import { FUNCTION_KEYS, type FunctionKey } from "@shared/functionPermissions";

/**
 * B24: the functions (export, import, delete) turned off for this person in the lab they're working in (the URL's lab, else the
 * remembered one), as GET /api/labs/me gives them (shared/functionPermissions.ts). Empty when signed out, and for the lab's
 * owner, its admins, view-only seats and Staff logins. The server refuses those routes either way; this only keeps the screens
 * from offering them (components/FunctionRefusalNotice.tsx hides every control marked data-fn).
 */
export function useFunctionsOff(): Set<FunctionKey> {
  const { data: memberships } = useMemberships();
  const activeLabId = useActiveLabId();
  const off = pickCurrentMembership(memberships, activeLabId)?.functionsOff ?? [];
  return new Set(FUNCTION_KEYS.filter((k) => off.includes(k)));
}
