// client/src/lib/labDepartments.ts (was stockDepartments.ts)
//
// REQ-198 (Heywood, Jasmin Santiago 2026-12-21): "can I add another department for the stock portion? so we also order
// things for the outpatient draw room." VeritaStock's item form and "Working in" list offered a fixed set of department
// names, so a lab that stocks a draw room had nowhere to put its items. The server has always stored the item's
// department as text; only the screens limited it.
//
// The rule: a lab's departments are the built-in names plus every department its own records already use. A new one is
// typed on a record (Department > Add a department) and is offered from then on, to everyone in that lab, for as long as
// a record uses it. Nothing else is stored, there is no list to maintain, and one lab's names never show in another's.
//
// Michael 2026-12-25 (option 1, "labs shoudl be able to add departments as we do in other areas of the program"): the
// same choice on VeritaComp programs, VeritaShift staffing studies and VeritaOps cost studies, each drawn by
// client/src/components/DepartmentSelect.tsx from that module's own records. VeritaQA keeps its departments as rows of
// their own, so its "Add a department" creates one for the lab through its existing route.

/** The Department dropdown's last choice on the item form. Not a department name: it opens the box to type one. */
export const ADD_DEPARTMENT = "__add_department__";

/** Longest department name the item form takes, so the list, the filter and the printed order stay readable. */
export const DEPARTMENT_MAX = 40;

const clean = (name: string | null | undefined) => String(name ?? "").replace(/\s+/g, " ").trim();
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The departments to offer: the built-in names in their own order, then the lab's own from A to Z. A name that differs
 * from one already listed only by capitals or spaces isn't listed twice, except `selected`, the value a dropdown holds
 * now: it is always offered exactly as stored, because a dropdown shows blank for a value it doesn't list.
 */
export function departmentChoices(
  builtIn: readonly string[],
  items: ReadonlyArray<{ department?: string | null }>,
  selected?: string | null,
): string[] {
  const own: string[] = [];
  if (selected && clean(selected) && !builtIn.includes(selected)) own.push(selected);
  for (const i of items) {
    // An item keeps the exact text stored on it, so a stored name is offered as it is, not cleaned.
    const name = String(i.department ?? "");
    if (!clean(name)) continue;
    if ([...builtIn, ...own].some((d) => sameName(clean(d), clean(name)))) continue;
    own.push(name);
  }
  return [...builtIn, ...own.sort((a, b) => a.localeCompare(b))];
}

/**
 * The department a typed name means. A name already offered comes back in its own spelling, so "chemistry" is Chemistry
 * and never a second department; anything else is the new name with its spaces tidied. Blank gives "".
 */
export function resolveDepartment(typed: string | null | undefined, choices: readonly string[]): string {
  const name = clean(typed).slice(0, DEPARTMENT_MAX).trim();
  if (!name) return "";
  return choices.find((c) => sameName(clean(c), name)) ?? name;
}
