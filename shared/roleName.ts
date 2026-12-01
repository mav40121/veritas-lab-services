// shared/roleName.ts
//
// B17 (2026-12-01): a laboratory role name, such as "Quality Manager" or "Section Lead", that the lab's owner or an admin gives a
// person in one laboratory (lab_members.role_name). It is a label only: shown on the Members page and in the access report, it
// never grants or removes a right. Rights still come from the person's role (owner, admin, staff), their seat and its module
// settings. The medical director designation and the CLIA roles in VeritaStaff are not renamed by it.

export const ROLE_NAME_MAX = 60;

export const ROLE_NAME_NOTE =
  "A role name is a label shown on screens and reports. It gives or takes away no access: access comes from the person's role and module access.";

/** A role name as typed, spaces tidied; null clears it; "bad" when it is too long or not text. */
export function cleanRoleName(v: unknown): string | null | "bad" {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return "bad";
  const s = v.replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > ROLE_NAME_MAX ? "bad" : s;
}
