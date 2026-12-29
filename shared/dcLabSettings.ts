// shared/dcLabSettings.ts
//
// VeritaDC lab-wide setup that only the lab's owner or an admin changes (Michael 2026-12-29, "VeritaDC approver and revision
// settings (Changes: every lab)" = 1): a manual's designated approvers, and the lab's minor-revision rule (re-sign, or carry
// signatures forward). Until then anyone whose seat had VeritaDC Edit could change both, Staff-role writers included, while
// VeritaDC approval workflows already needed an owner or admin (canManageLabMembers in server/routes.ts).
//
// One rule for both sides. server/routes.ts refuses those writes with DC_LAB_SETTING_ADMIN_ONLY through canChangeDcLabSettings
// (after requireModuleEdit("veritapolicy"), which still applies: an admin also needs Edit on VeritaDC), and the same routes'
// GETs return can_edit from it, which VeritaPolicyMyPoliciesPage uses to show or hide the controls. Reads are unchanged.

export const DC_LAB_SETTING_ADMIN_ONLY = "DC_LAB_SETTING_ADMIN_ONLY";
export const DC_LAB_SETTING_ADMIN_ONLY_MESSAGE = "An owner or admin of this laboratory sets this.";

/**
 * The lab-scope role (req.scope.role from labScopeMiddleware: "owner", "admin", "staff" or null) that may change a manual's
 * approvers and the minor-revision rule. labScopeMiddleware already gives "admin" to an organization owner or admin and to
 * Veritas support, the same as for the workflow routes.
 */
export function canChangeDcLabSettings(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}
