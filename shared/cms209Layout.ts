// How a CMS 209's lines are laid out, per organization (Michael 2026-12-24: "match their 209 to the email layout", for
// Lifepoint Health; CLAUDE.md "Client asks: who this changes", sort 2: their preference is their organization's setting and
// every other customer keeps the default).
//   per_person   (the default): one line per person, a line added only for each TC/TS specialty (#2097).
//   per_position: one line per CLIA position, TC/TS one line per specialty, the name on the first line only (#2095).
// M or H is on every line in both; one laboratory director and the last-two-years roster are the same in both.
export const CMS209_LAYOUTS = ["per_person", "per_position"] as const;
export type Cms209Layout = (typeof CMS209_LAYOUTS)[number];
export const CMS209_DEFAULT_LAYOUT: Cms209Layout = "per_person";

/** The layout a stored value means: only the exact string "per_position" changes it; NULL or anything else is the default. */
export function storedCms209Layout(v: unknown): Cms209Layout {
  return v === "per_position" ? "per_position" : CMS209_DEFAULT_LAYOUT;
}

/** A layout sent to the admin route: one of the two names, or null for the default. Anything else is refused. */
export function cleanCms209Layout(v: unknown): { ok: true; layout: Cms209Layout | null } | { ok: false; error: string } {
  if (v === null || v === "per_person") return { ok: true, layout: v === null ? null : "per_person" };
  if (v === "per_position") return { ok: true, layout: "per_position" };
  return { ok: false, error: 'layout must be "per_person", "per_position" or null.' };
}
