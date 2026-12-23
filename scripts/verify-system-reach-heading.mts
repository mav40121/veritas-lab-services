// Receipt for shared/systemReachHeading.ts (2026-12-23, Michael option 1): the security settings card's heading. One whole
// organization (every lab of it, nothing outside it) reads "System-wide: applies to all N <organization> labs", N without the
// practice labs, which the note names; any other reach keeps "Security settings for your system". Lifepoint's case: 70 labs and
// the practice lab, reached by Johnson as organization admin. Prints PASS/FAIL, exits 1 on any FAIL.
//   npx tsx scripts/verify-system-reach-heading.mts
import { systemReachHeading } from "../shared/systemReachHeading";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  :: " + detail : ""}`); if (!ok) failures++; };
const org = (o: Partial<{ id: number; name: string; labs: number; practiceLabs: number; reachesAll: boolean }>) =>
  ({ id: 8, name: "Lifepoint Health", labs: 70, practiceLabs: 1, reachesAll: true, ...o });

const lp = systemReachHeading(71, [org({})], 0);
check("Lifepoint: 70 labs and the practice lab, whole organization", lp.title === "System-wide: applies to all 70 Lifepoint Health labs" && lp.systemWide && lp.organizationName === "Lifepoint Health", lp.title);
check("the note names the practice lab and says it's set once", lp.note === "Also covers Lifepoint Health's practice lab. Set once here for the whole organization, not lab by lab.", String(lp.note));
const noPractice = systemReachHeading(3, [org({ name: "Org X", labs: 3, practiceLabs: 0 })], 0);
check("no practice lab: no practice line", noPractice.title === "System-wide: applies to all 3 Org X labs" && noPractice.note === "Set once here for the whole organization, not lab by lab.", String(noPractice.note));
const two = systemReachHeading(2, [org({ name: "Org X", labs: 0, practiceLabs: 2 })], 0);
check("two practice labs counted in words", /2 practice labs/.test(two.note || ""), String(two.note));
const one = systemReachHeading(1, [org({ name: "Org X", labs: 1, practiceLabs: 0 })], 0);
check("one lab reads in the singular", one.title === "System-wide: applies to the 1 Org X lab", one.title);
const partial = systemReachHeading(69, [org({ labs: 68, reachesAll: false })], 0);
check("part of an organization (an owner without org admin): the old title", partial.title === "Security settings for your system" && !partial.systemWide && partial.note === null);
const outside = systemReachHeading(72, [org({})], 1);
check("a lab outside the organization too: the old title", outside.title === "Security settings for your system" && !outside.systemWide);
const twoOrgs = systemReachHeading(5, [org({ id: 1, name: "A", labs: 2, practiceLabs: 0 }), org({ id: 2, name: "B", labs: 3, practiceLabs: 0 })], 0);
check("two organizations: the old title", twoOrgs.title === "Security settings for your system" && !twoOrgs.systemWide);
const unnamed = systemReachHeading(3, [org({ name: "  ", labs: 3, practiceLabs: 0 })], 0);
check("an organization with no name: the old title", unnamed.title === "Security settings for your system");
const none = systemReachHeading(0, [], 0);
check("no reach: the old title", none.title === "Security settings for your system" && !none.systemWide);
const withLead = systemReachHeading(72, [org({ leadershipLocations: 1 } as any)], 0);
check("Lifepoint with its leadership location: still 70 labs, and the note names both", withLead.title === "System-wide: applies to all 70 Lifepoint Health labs"
  && withLead.note === "Also covers Lifepoint Health's practice lab and its leadership location. Set once here for the whole organization, not lab by lab.", String(withLead.note));
const leadOnly = systemReachHeading(4, [org({ name: "Org X", labs: 3, practiceLabs: 0, leadershipLocations: 1 } as any)], 0);
check("a leadership location and no practice lab", leadOnly.note === "Also covers Org X's leadership location. Set once here for the whole organization, not lab by lab.", String(leadOnly.note));
check("no em dash in any heading or note", [lp, noPractice, two, one, partial].every((h) => !/\u2014/.test(h.title + (h.note || ""))));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASS");
process.exit(failures ? 1 : 0);
