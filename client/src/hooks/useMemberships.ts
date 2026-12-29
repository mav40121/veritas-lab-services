import { useQuery } from "@tanstack/react-query";
import { isLoggedIn } from "@/lib/auth";

export interface Membership {
  membershipId: number;
  labId: number;
  cliaNumber: string | null;
  labName: string | null;
  role: string;
  // #84: the seat this user holds IN THIS LAB ('active', 'view_only',
  // 'staff_portal', ...), null when none. Optional for deploy skew.
  seatType?: string | null;
  // Michael Q182 = 1: a Staff login sees only their own competency data in this lab, and ownEmployeeId is their roster row (null
  // when the seat has no link or isn't active). Decided per lab on the server. Optional for deploy skew.
  competencyOwnOnly?: boolean;
  // Step D: in VeritaDC this person sees only what's assigned to them, plus a read-only lookup (server/policyReadSign.ts).
  documentsOwnOnly?: boolean;
  // An admin the lab's owner has limited here (shared/adminModuleLimits.ts): View, Edit or Hidden per module, as their seat holds
  // it, so useIsReadOnly answers as the server's edit check does. Null for everyone else. Optional for deploy skew.
  adminModuleSettings?: Record<string, "view" | "edit" | "hidden"> | null;
  // B17: modules hidden for this person in this lab (shared/moduleVisibility.ts); the menus and module list leave them out.
  // Always empty for the lab's owner and admins the owner hasn't limited. Optional for deploy skew.
  hiddenModules?: string[];
  // B17: the manuals (sub-manuals included) this person's VeritaDC edit is limited to in this lab; null or absent for every
  // manual (shared/dcManualLimit.ts). Optional for deploy skew.
  dcManualLimit?: number[] | null;
  // B24: export, import or delete turned off for this person in this lab (shared/functionPermissions.ts); the screens hide those
  // controls. Always empty for owners, admins, view-only seats and Staff logins. Optional for deploy skew.
  functionsOff?: string[];
  ownEmployeeId?: number | null;
  permissions: Record<string, any>;
  isPrimaryLab: boolean;
  // STATIC account-home-lab flag derived from users.lab_id, which the
  // NavBar switcher never touches. isPrimaryLab FOLLOWS the switcher
  // (POST /api/labs/me/default flips it), so it cannot distinguish "my
  // lab" from "a lab I switched into" — this flag can. Optional because
  // older server responses do not carry it (deploy skew).
  isAccountHomeLab?: boolean;
  lastActiveAt: string | null;
  plan: string | null;
  subscriptionStatus: string | null;
  subscriptionExpiresAt: string | null;
  // BUG-173: the lab pays by card through Stripe (a subscription id on file and status 'active'). False on a comped
  // lab whose plan was set by hand. Optional for deploy skew; read only `=== false` as "no card subscription".
  hasCardSubscription?: boolean;
  // Accreditation flags from labs.accreditation_*. Used by lab-aware
  // modules (e.g. VeritaResponse) to filter accreditor pickers and
  // renderer cards to bodies the lab actually claims. CMS/CLIA is
  // always implicit and not stored here.
  accreditationCap: boolean;
  accreditationTjc: boolean;
  accreditationCola: boolean;
  accreditationAabb: boolean;
  // ISO 15189 add-on (#108): the lab may file findings under ISO 15189.
  accreditationIso?: boolean;
  // Per-lab time zone (2026-10-26): IANA zone the lab's calendar day is computed in (shared/labTimeZone.ts).
  timeZone?: string;
  // CLIA certificate active-through date for this lab (latest active
  // cert by expiration_date). ISO YYYY-MM-DD when set, null when the
  // lab hasn't entered one. Informational only — never gates module
  // access (cert renewals can take months and freezing the app on an
  // expired CLIA would punish the lab for a CMS lag).
  cliaCertExpirationDate: string | null;
  // NYS CLEP Phase-0: governing regime. 'CLIA' (default) or 'NYS-CLEP' for a
  // New York (CLIA-exempt) lab, which is DUAL: CLEP plus its national accreditor
  // (the accreditation* flags above). nysSuggested is a soft hint (owner's
  // physical state is NY) that never auto-applies. Optional for deploy skew.
  primaryRegime?: "CLIA" | "NYS-CLEP";
  nysPermitType?: "none" | "in-state" | "out-of-state";
  nysSuggested?: boolean;
  // USON bake-off: true when this lab holds representative sample data (not a
  // real facility, no real measurements). Drives the NavBar sample-data banner
  // and export watermark. Optional for deploy skew (older responses omit it).
  isDemo?: boolean;
  isRepository?: boolean;
  // A system's practice lab (server/practiceLab.ts): listed right after the leadership location, a banner on every page.
  // Optional for deploy skew.
  isPractice?: boolean;
  // A system's leadership location (server/leadershipLocation.ts): listed first (Michael 2026-12-28), only Shared files and
  // Members. Optional for deploy skew.
  isLeadership?: boolean;
  // System/Organization entity (Phase 1). Set when this lab belongs to an org
  // (a multi-lab customer "system"); null/undefined for a standalone lab. The
  // LabSwitcher groups labs by organizationId under organizationName. Optional
  // for deploy skew; a missing value renders the lab ungrouped as before.
  organizationId?: number | null;
  organizationName?: string | null;
  // Veritas support access only (docs/design/VLS_Support_Access_Design.docx):
  // a Veritas Lab Services person reaching a client lab with no membership and
  // no seat. The switcher lists these under "Client labs".
  viaVlsSupport?: boolean;
  // Default review interval (months) for a NEW policy on this lab: 24 (biennial,
  // the CLIA/CAP floor) or 12 (annual) for a state that requires it (MA). The
  // VeritaPolicy upload dialog seeds its interval picker from this. Optional for
  // deploy skew; treat a missing value as 24.
  defaultReviewIntervalMonths?: number;
}

// Resolve the set of accreditors a lab is allowed to file findings under.
// CMS and Other are always allowed (every lab holds CLIA; Other is the
// escape hatch). Mirrors getLabAllowedAccreditors on the server.
export function allowedAccreditorsForMembership(m: Membership | null | undefined): Set<string> {
  const allowed = new Set<string>(['CMS', 'Other']);
  if (!m) return allowed;
  if (m.accreditationCap)  allowed.add('CAP');
  if (m.accreditationTjc)  allowed.add('TJC');
  if (m.accreditationCola) allowed.add('COLA');
  if (m.accreditationAabb) allowed.add('AABB');
  if (m.accreditationIso)  allowed.add('ISO');
  return allowed;
}

export function useMemberships() {
  return useQuery<Membership[]>({
    queryKey: ["/api/labs/me"],
    enabled: isLoggedIn(),
  });
}
