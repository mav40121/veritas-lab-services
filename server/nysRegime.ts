// One NYS answer for VeritaStaff and the competency schedule (NYS build PR 0; Michael Q53 = 1, 2026-12-17).
//
// Before this, a lab had two NYS switches that never talked: labs.primary_regime (the Laboratory Jurisdiction card,
// Phase 0, PR #985), which drives VeritaComp's 8-element CLEP assessment, and staff_labs.includes_nys (VeritaStaff's
// older "Also operates under New York State requirements" box), which drives the competency due-date engine. A lab set
// to NYS DOH / CLEP on its jurisdiction card still got the national-only schedule in VeritaStaff.
//
// Rule: the VeritaStaff lab is NYS when its own box is ticked OR its lab's jurisdiction is NYS-CLEP. The box is never
// written here, so a CLIA lab, and a lab that ticked the box itself (for example an out-of-state lab holding a New York
// permit), behaves exactly as before. Saved due dates follow at the next recorded competency, as when the box is ticked.
import { isNysRegime } from "./competencySchedule";

/** True when the lab's Laboratory Jurisdiction (labs.primary_regime) is NYS DOH / CLEP. */
export function nysFromJurisdiction(sqlite: any, tier2LabId: unknown): boolean {
  const id = Number(tier2LabId);
  if (!Number.isInteger(id) || id <= 0) return false;
  const row = sqlite.prepare("SELECT primary_regime FROM labs WHERE id = ?").get(id) as { primary_regime?: string } | undefined;
  return isNysRegime(row?.primary_regime);
}

/** The NYS flag for a staff_labs row: its own includes_nys box, or its lab's NYS-CLEP jurisdiction. */
export function staffLabIsNys(sqlite: any, staffLab: { includes_nys?: unknown; tier2_lab_id?: unknown } | null | undefined): boolean {
  if (!staffLab) return false;
  if (Number(staffLab.includes_nys) === 1) return true;
  return nysFromJurisdiction(sqlite, staffLab.tier2_lab_id);
}

/** A staff_labs row as the client receives it: unchanged, plus whether the lab's jurisdiction makes it NYS. */
export function withNysSource<T>(sqlite: any, staffLab: T): T {
  if (!staffLab) return staffLab;
  return { ...(staffLab as any), nys_from_jurisdiction: nysFromJurisdiction(sqlite, (staffLab as any).tier2_lab_id) };
}
