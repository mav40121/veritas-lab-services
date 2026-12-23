// Receipt for client/src/lib/currentLab.ts defaultMembership and pickCurrentMembership (2026-12-23, Lifepoint: Jennifer Small,
// lab 101 and practice lab 120, neither primary, opened in the practice lab, so lab 101's certificates read as missing).
// The practice lab is listed first (Q107); with no lab in the URL and none remembered, the working lab is the primary, else the first
// real lab, else the first. Prints PASS/FAIL; exits 1 on any FAIL.
//   npx tsx scripts/verify-current-lab-default.mts
import { defaultMembership, pickCurrentMembership } from "../client/src/lib/currentLab";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`);
  if (!ok) failures++;
};
type M = { labId: number; isPrimaryLab?: boolean; isPractice?: boolean };
const practice: M = { labId: 120, isPrimaryLab: false, isPractice: true };
const real: M = { labId: 101, isPrimaryLab: false, isPractice: false };
const other: M = { labId: 52, isPrimaryLab: false, isPractice: false };
const id = (m: M | null) => (m ? m.labId : null);

// Jennifer's list, as /api/labs/me orders it (practice first), nothing in the URL, nothing remembered.
check("practice listed first, one real lab, no primary, nothing remembered: the real lab", id(pickCurrentMembership([practice, real], null, null)) === 101, String(id(pickCurrentMembership([practice, real], null, null))));
check("the old rule's answer on the same list was the practice lab (the bug)", ([practice, real].find((x) => x.isPrimaryLab) ?? [practice, real][0]).labId === 120);
check("several real labs, no primary: the first real lab in list order", id(pickCurrentMembership([practice, other, real], null, null)) === 52);
check("a primary is set: the primary wins", id(pickCurrentMembership([practice, other, { ...real, isPrimaryLab: true }], null, null)) === 101);
check("the practice lab marked primary (chosen in the switcher): the practice lab", id(pickCurrentMembership([{ ...practice, isPrimaryLab: true }, real], null, null)) === 120);
check("the practice lab remembered: the practice lab", id(pickCurrentMembership([practice, real], null, 120)) === 120);
check("the practice lab in the URL: the practice lab", id(pickCurrentMembership([practice, real], 120, 101)) === 120);
check("a real lab in the URL beats a remembered practice lab", id(pickCurrentMembership([practice, real], 101, 120)) === 101);
check("a remembered lab no longer in the list is skipped: the default", id(pickCurrentMembership([practice, real], null, 999)) === 101);
check("only a practice lab: the practice lab", id(pickCurrentMembership([practice], null, null)) === 120);
check("memberships with no isPractice field (older server): the first, as before", id(pickCurrentMembership([{ labId: 7 }, { labId: 8 }], null, null)) === 7);
const leadership = { labId: 130, isPrimaryLab: false, isPractice: false, isLeadership: true } as any;
check("a leadership location listed first, no primary, nothing remembered: the real lab", id(pickCurrentMembership([leadership, real] as any, null, null)) === 101);
check("practice lab, leadership location and a real lab: the real lab", id(pickCurrentMembership([practice, leadership, real] as any, null, null)) === 101);
check("the leadership location remembered or in the URL: the leadership location", id(pickCurrentMembership([leadership, real] as any, null, 130)) === 130 && id(pickCurrentMembership([leadership, real] as any, 130, null)) === 130);
check("only a leadership location: the leadership location", id(pickCurrentMembership([leadership] as any, null, null)) === 130);
check("no memberships: null", pickCurrentMembership([], null, null) === null && pickCurrentMembership(null, null, null) === null && defaultMembership(undefined) === null);
check("defaultMembership alone: practice first, real second -> real", id(defaultMembership([practice, real])) === 101);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
