// client/src/components/DepartmentSelect.tsx
//
// The Department dropdown with "Add a department..." as its last choice (Michael 2026-12-25, option 1: VeritaComp,
// VeritaShift and VeritaOps get the choice VeritaStock has had since REQ-198). The caller gives the choices, built with
// departmentChoices from its own lab's records, so a name typed here is offered to everyone in that lab once a saved record
// uses it, and never in another lab. Choosing "Add a department..." swaps the dropdown for a box; each keystroke hands the
// caller the department the typed text means (resolveDepartment: a name already offered in its own spelling, else the
// typed name tidied), and "" while the box is blank, so the caller's save stays off until a name is typed.
import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ADD_DEPARTMENT, DEPARTMENT_MAX, resolveDepartment } from "@/lib/labDepartments";

export const ADD_DEPARTMENT_LABEL = "Add a department...";

export function DepartmentSelect({
  choices, value, onChange, testId, note, native = false, triggerClassName, disabled = false,
}: {
  /** The departments to offer, in order, including `value` (departmentChoices does both). */
  choices: readonly string[];
  value: string;
  onChange: (department: string) => void;
  /** data-testid of the dropdown itself (kept as the screens already had it); <id>-add, <id>-new and <id>-back for the rest. */
  testId: string;
  /** Said under the box, e.g. "Creating this study adds the department for everyone in your lab." */
  note: string;
  /** A plain <select>, for a form that uses them (VeritaOps). */
  native?: boolean;
  triggerClassName?: string;
  disabled?: boolean;
}) {
  // null while picking from the list; the text being typed once "Add a department..." is chosen.
  const [typed, setTyped] = useState<string | null>(null);
  // What was picked before the box opened, for "Pick from the list", and the choices a typed name is matched against
  // (taken when the box opens, so the half-typed name the caller now holds is never matched against itself).
  const [before, setBefore] = useState<{ value: string; choices: readonly string[] }>({ value, choices });

  // The form set the department itself (VeritaOps' "Start from a template" does): the box closes and the list shows it.
  useEffect(() => {
    if (typed !== null && value !== resolveDepartment(typed, before.choices)) setTyped(null);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (v: string) => {
    if (v !== ADD_DEPARTMENT) { onChange(v); return; }
    setBefore({ value, choices });
    setTyped("");
    onChange("");
  };

  if (typed !== null) {
    return (
      <div className="space-y-1">
        <Input
          autoFocus
          value={typed}
          onChange={(e) => { setTyped(e.target.value); onChange(resolveDepartment(e.target.value, before.choices)); }}
          maxLength={DEPARTMENT_MAX}
          placeholder="New department name"
          aria-label="New department name"
          disabled={disabled}
          data-testid={`${testId}-new`}
        />
        <p className="text-xs text-muted-foreground">
          {note}{" "}
          <button type="button" className="underline hover:text-foreground" onClick={() => { setTyped(null); onChange(before.value); }} data-testid={`${testId}-back`}>
            Pick from the list
          </button>
        </p>
      </div>
    );
  }

  if (native) {
    return (
      <select
        className={triggerClassName ?? "border rounded-md h-9 px-2 text-sm w-full bg-background"}
        value={value}
        onChange={(e) => pick(e.target.value)}
        disabled={disabled}
        aria-label="Department"
        data-testid={testId}
      >
        {choices.map((d) => <option key={d} value={d}>{d}</option>)}
        <option value={ADD_DEPARTMENT} data-testid={`${testId}-add`}>{ADD_DEPARTMENT_LABEL}</option>
      </select>
    );
  }

  return (
    <Select value={value} onValueChange={pick} disabled={disabled}>
      <SelectTrigger className={triggerClassName} data-testid={testId}><SelectValue /></SelectTrigger>
      <SelectContent>
        {choices.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
        <SelectItem value={ADD_DEPARTMENT} data-testid={`${testId}-add`}>{ADD_DEPARTMENT_LABEL}</SelectItem>
      </SelectContent>
    </Select>
  );
}
