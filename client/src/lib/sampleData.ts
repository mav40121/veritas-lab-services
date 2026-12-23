// client/src/lib/sampleData.ts
//
// Where a VeritaCheck study form offers its sample data ("Load Demo Data", Michael 2026-12-23, M2 = option 1): only in the
// public demo lab (is_demo) and a system's practice lab (is_practice), an allowlist, never on a real laboratory's form. The
// button overwrote the test name, date, criterion and analyzer columns with made-up Creatinine results, so on a real lab's
// form one click put made-up values where a lab records its own (CLAUDE.md's data provenance rule). The sample data lives in
// the page; no route serves it.
export function sampleDataAllowed(membership: { isDemo?: boolean; isPractice?: boolean } | null | undefined): boolean {
  return !!membership && (membership.isDemo === true || membership.isPractice === true);
}
