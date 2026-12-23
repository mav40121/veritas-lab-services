// client/src/lib/currentLab.ts
//
// BUG-041 (2026-10-12): which of the user's labs is "current". On a /labs/:id page it is that lab. On a page with no
// lab in its URL (the VeritaAssure overview, marketing pages, un-prefixed module links) it is the lab the user was
// last in (remembered by NavBar on every /labs/:id page and by the switcher), when that lab is still in their list;
// only then the default membership. Falling straight to the primary is what moved Michael from
// Redington-Fairview (Veritas support access, never primary) to "Michaels Lab" on every module switch.
//
// The default (2026-12-23, Lifepoint, Jennifer Small): the primary membership, else the first that isn't a system's
// practice lab, else the first. The practice lab is listed first (Q107), so with no primary set a new director opened
// in the practice lab and lab 101's certificates read as missing. A lab in the URL or a remembered lab still wins, so
// someone who picked the practice lab stays in it.
import { getPersistedActiveLabId } from "@/lib/auth";

type Pickable = { labId: number; isPrimaryLab?: boolean; isPractice?: boolean; isLeadership?: boolean };

/**
 * The working lab when neither the URL nor the remembered lab names one: primary, else the first real lab (not a practice lab
 * and not a system's leadership location, server/leadershipLocation.ts), else the first.
 */
export function defaultMembership<T extends Pickable>(memberships: T[] | null | undefined): T | null {
  if (!memberships || memberships.length === 0) return null;
  return memberships.find((x) => x.isPrimaryLab) ?? memberships.find((x) => !x.isPractice && !x.isLeadership) ?? memberships[0];
}

export function pickCurrentMembership<T extends Pickable>(
  memberships: T[] | null | undefined,
  urlLabId: number | null,
  remembered: number | null = getPersistedActiveLabId(),
): T | null {
  if (!memberships || memberships.length === 0) return null;
  if (urlLabId) {
    const m = memberships.find((x) => x.labId === urlLabId);
    if (m) return m;
  }
  if (remembered) {
    const m = memberships.find((x) => x.labId === remembered);
    if (m) return m;
  }
  return defaultMembership(memberships);
}
