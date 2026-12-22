// shared/delegationPaperSignature.ts
//
// A Letter of Delegation the medical director signed on paper (REQ-201, Redington 2026-12-22, Michael Q106 = 1). Some
// medical directors sign on paper and never log in, so their letters sat as drafts and every delegated duty (QC co-sign,
// findings, equipment review, verification, competency) stayed blocked. The lab's owner or an admin now records the paper
// signature: the director's name as signed, the date on the paper, and where the signed original is kept, with a scan if
// they have one. The record never says the owner signed. It says the director signed on paper, where the original is, and
// who entered it, the way VeritaComp's "Enter a sign-off from paper" works. The Delegations tab and the printed letter
// read the same sentence, from paperSignatureNote.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2026-12-18" -> "December 18, 2026", with no time zone involved; anything else is returned as given. */
export function longDate(day: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || "").trim());
  if (!m) return String(day || "");
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}, ${m[1]}` : String(day);
}

/** The one sentence the Delegations tab and the printed letter show for a letter signed on paper. */
export function paperSignatureNote(p: { signedName: string; signedDay: string; location: string; enteredBy: string; enteredDay: string }): string {
  return `Signed on paper by ${p.signedName} on ${longDate(p.signedDay)}. Original kept at ${p.location}. Entered into VeritaAssure by ${p.enteredBy} on ${longDate(p.enteredDay)}.`;
}

export const PAPER_NAME_MAX = 120;
export const PAPER_LOCATION_MAX = 200;

/** Why a paper signature can't be recorded, or null when it can. today is the lab's own date (YYYY-MM-DD). */
export function paperSignatureProblem(b: { signedName?: unknown; signedDate?: unknown; paperLocation?: unknown }, today: string): { code: string; error: string } | null {
  const name = String(b.signedName ?? "").replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > PAPER_NAME_MAX || !/\p{L}/u.test(name)) {
    return { code: "NAME_REQUIRED", error: "Enter the medical director's name as it is signed on the paper letter." };
  }
  const day = String(b.signedDate ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const valid = !!m && !Number.isNaN(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toISOString().slice(0, 10) === day;
  if (!valid) return { code: "DATE_REQUIRED", error: "Enter the date the medical director signed the paper letter." };
  if (day > today) return { code: "FUTURE_DATE", error: "The date signed can't be after today." };
  const loc = String(b.paperLocation ?? "").replace(/\s+/g, " ").trim();
  if (loc.length < 3 || loc.length > PAPER_LOCATION_MAX) {
    return { code: "LOCATION_REQUIRED", error: "Enter where the signed paper original is kept, for example the lab office binder." };
  }
  return null;
}
