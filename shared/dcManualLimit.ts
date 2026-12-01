// shared/dcManualLimit.ts
//
// B17 (2026-12-01): VeritaDC edit limited to chosen manuals. For a seat with Edit on VeritaDC, the lab's owner or an admin can
// limit editing to chosen manuals (Members page, Module access). A chosen manual brings its sub-manuals with it. Outside them the
// person reads approved documents as before but can't create, revise, submit, approve, reject or retire; a VeritaDC change that
// covers the whole laboratory (settings, approval routes, groups, IQCP, the master list) is outside too. The server checks it in
// requireModuleEdit for every VeritaDC write (server/dcManualLimit.ts), on a new document after its upload is read, and on
// every approval (recordApprovalDecision). Stored in the seat's permissions as dcManuals: [manual ids]; absent means every
// manual, exactly as before.

export const MANUAL_NOT_ALLOWED = "MANUAL_NOT_ALLOWED";
export const BAD_MANUALS = "BAD_MANUALS";

/** The manuals a seat's VeritaDC edit is limited to, or null for every manual (nothing stored, or not the mode shape). */
export function seatManualLimit(perms: unknown): number[] | null {
  let p: any = perms;
  if (typeof p === "string") {
    try { p = JSON.parse(p || "{}"); } catch { return null; }
  }
  if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.mode !== "string" || !Array.isArray(p.dcManuals)) return null;
  return [...new Set<number>(p.dcManuals.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))];
}

/** The chosen manuals and every manual under them, from the lab's manuals (id, parent_id). */
export function manualsUnder(manuals: ReadonlyArray<{ id: number; parent_id: number | null }>, chosen: readonly number[]): Set<number> {
  const out = new Set<number>(chosen.filter((id) => manuals.some((m) => m.id === id)));
  let grew = true;
  while (grew) {
    grew = false;
    for (const m of manuals) if (m.parent_id != null && out.has(m.parent_id) && !out.has(m.id)) { out.add(m.id); grew = true; }
  }
  return out;
}

export function manualLimitMessage(names: readonly string[]): string {
  const list = names.length ? names.join(", ") : "no manual in this laboratory";
  return `You can change VeritaDC™ documents only in the manuals chosen for you (${list}). Ask the account owner or an admin if you need another one.`;
}

export const LAB_WIDE_CHANGE_MESSAGE =
  "This VeritaDC™ change covers the whole laboratory, not one manual, and your editing is limited to chosen manuals. Ask the account owner or an admin.";
