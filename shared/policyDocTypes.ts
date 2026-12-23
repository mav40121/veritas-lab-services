// shared/policyDocTypes.ts
//
// VeritaDC document types (Michael 2026-11-03, Q151/Q154; parity plan Phase 1 item 2). Heywood's MediaLab library types
// every document, and each type decides whether it needs periodic review and whether staff read and sign it (a form or a
// job aid skips both there). Each lab sets its own rule per type in policy_doc_type_settings; a type the lab has not set,
// and a document with no type, behave exactly as before (periodic review on, read-and-sign on).

export const POLICY_DOC_TYPES = [
  { key: "policy", label: "Policy" },
  { key: "procedure", label: "Procedure" },
  { key: "form", label: "Form" },
  { key: "job_aid", label: "Job aid" },
  { key: "iqcp", label: "IQCP" },
  { key: "manufacturer_insert", label: "Manufacturer's insert" },
  { key: "template", label: "Template" },
  { key: "attachment", label: "Attachment" },
  { key: "other", label: "Other" },
] as const;

export type PolicyDocType = (typeof POLICY_DOC_TYPES)[number]["key"];

export const isPolicyDocType = (s: unknown): s is PolicyDocType =>
  typeof s === "string" && POLICY_DOC_TYPES.some((t) => t.key === s);

export const docTypeLabel = (s: string | null | undefined) => POLICY_DOC_TYPES.find((t) => t.key === s)?.label ?? null;

// Types that always need an approval before they are current (Michael 2026-12-23, option 1): 42 CFR 493.1251(d) says
// procedures "must be approved, signed, and dated by the current laboratory director before use", so a policy, procedure or
// IQCP can never skip it, and neither can "Other", which may hold either. Any other type a lab may set to need no approval.
export const APPROVAL_ALWAYS_REQUIRED_TYPES: readonly PolicyDocType[] = ["policy", "procedure", "iqcp", "other"];
export const typeMaySkipApproval = (t: string | null | undefined): boolean =>
  isPolicyDocType(t) && !(APPROVAL_ALWAYS_REQUIRED_TYPES as readonly string[]).includes(t);

export type DocTypeRule = {
  doc_type: PolicyDocType;
  label: string;
  requires_periodic_review: boolean;
  requires_read_and_sign: boolean;
  // false only for a type the lab set to need no approval, and only where typeMaySkipApproval allows it.
  requires_approval: boolean;
  may_skip_approval: boolean;
  default_review_months: number | null; // null = the lab's usual interval
  set_by_lab: boolean;
};

/** The rule for every type: the lab's own where set, otherwise today's behavior. */
export function docTypeRules(
  rows: { doc_type: string; requires_periodic_review: number | null; requires_read_and_sign: number | null; default_review_months: number | null; requires_approval?: number | null }[]
): DocTypeRule[] {
  return POLICY_DOC_TYPES.map((t) => {
    const r = rows.find((x) => x.doc_type === t.key);
    const maySkip = typeMaySkipApproval(t.key);
    return {
      doc_type: t.key,
      label: t.label,
      requires_periodic_review: r?.requires_periodic_review == null ? true : r.requires_periodic_review === 1,
      requires_read_and_sign: r?.requires_read_and_sign == null ? true : r.requires_read_and_sign === 1,
      requires_approval: !maySkip || r?.requires_approval == null ? true : r.requires_approval === 1,
      may_skip_approval: maySkip,
      default_review_months: r?.default_review_months ?? null,
      set_by_lab: !!r,
    };
  });
}

// Review intervals a lab may set as a type's default (months), matching the upload picker.
export const DOC_TYPE_REVIEW_MONTHS = [6, 12, 24, 36] as const;

/** The words a document made current with no approval carries, wherever its approval would show. */
export function currentWithoutApprovalText(name: string | null | undefined, day: string | null | undefined): string {
  return `Current without approval (type needs none): loaded by ${name || "name not on file"}${day ? ` on ${day}` : ""}`;
}

/** The line under an upload's type and review interval: what will happen with the current choices (Michael 2026-12-23). */
export function uploadApprovalHint(rule: { label: string; requires_approval: boolean } | null | undefined): string {
  return rule && !rule.requires_approval
    ? `Current on upload: ${rule.label} needs no approval in this lab`
    : "Needs approval once before it's current";
}

/** The review interval's "none" choice, which never means "no approval" unless the type needs none. */
export function noReReviewLabel(rule: { requires_approval: boolean } | null | undefined): string {
  return rule && !rule.requires_approval ? "No periodic re-review" : "No periodic re-review (still approved once)";
}

/**
 * A workflow's name in a picker, with its step count said once. A name that already carries a count keeps it, with the grammar
 * fixed ("TC review then LD approval (2 step)", the name labs were given before 2026-12-23, reads "(2 steps)"); any other name gets
 * the count added.
 */
export function workflowOptionLabel(name: string, steps: number): string {
  const counted = /\(\s*(\d+)\s*steps?\s*\)/i;
  const m = name.match(counted);
  if (m) return name.replace(counted, `(${m[1]} ${Number(m[1]) === 1 ? "step" : "steps"})`);
  return `${name} (${steps} ${steps === 1 ? "step" : "steps"})`;
}
