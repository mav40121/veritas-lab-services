// What the security settings card says it covers (2026-12-23, Michael option 1: "title the card 'System-wide: applies to all 70
// Lifepoint labs'"). The card's reach comes from server/twoFactor.ts systemReach: every lab the person owns, every lab of an
// organization they are billing owner of, and every lab of an organization they are an active owner or admin of.
//
// When that reach is exactly one whole organization (every one of its labs, and no lab outside it), the title is
// "System-wide: applies to all N <organization> labs", N counting the organization's laboratories and not its practice labs,
// with a note under it naming the practice labs it also covers. Otherwise the title stays "Security settings for your system"
// and the card lists the labs, as before.

export interface ReachOrg { id: number; name: string; labs: number; practiceLabs: number; reachesAll: boolean }

export interface ReachHeading { title: string; note: string | null; systemWide: boolean; organizationName: string | null }

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

export function systemReachHeading(reachLabs: number, organizations: ReachOrg[], labsOutsideOrganizations: number): ReachHeading {
  const whole = organizations.length === 1 && labsOutsideOrganizations === 0 && organizations[0].reachesAll && reachLabs > 0
    ? organizations[0] : null;
  if (!whole || !whole.name.trim()) {
    return { title: "Security settings for your system", note: null, systemWide: false, organizationName: null };
  }
  const name = whole.name.trim();
  const title = whole.labs === 1 ? `System-wide: applies to the 1 ${name} lab` : `System-wide: applies to all ${whole.labs} ${name} labs`;
  const note = whole.practiceLabs > 0
    ? `Also covers ${name}'s ${whole.practiceLabs === 1 ? "practice lab" : plural(whole.practiceLabs, "practice lab", "practice labs")}. Set once here for the whole organization, not lab by lab.`
    : "Set once here for the whole organization, not lab by lab.";
  return { title, note, systemWide: true, organizationName: name };
}
