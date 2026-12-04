// server/ecfrCliaFetch.ts
//
// B25: reads the current text of 42 CFR 493 Subpart I from the eCFR's public API (https://www.ecfr.gov/developers/documentation/api/v1),
// documented Versioner endpoints only:
//   GET /api/versioner/v1/titles.json                                    title 42's "up_to_date_as_of" (the eCFR's own "current as of" date)
//   GET /api/versioner/v1/versions/title-42.json?part=493&subpart=I&issue_date[lte]=<that date>   each section's amendment dates
//   GET /api/versioner/v1/full/<that date>/title-42.xml?part=493&subpart=I                          the Subpart I text
// Production calls it only from the weekly job and the admin route (server/ecfrCliaCheck.ts). Tests pass a fake fetch that serves the
// saved responses in tests/fixtures/ecfr; nothing in CI calls ecfr.gov. Throws on any answer it can't use, so a caller records an error
// and never compares against half a response.

export const ECFR_ORIGIN = "https://www.ecfr.gov";
export const ECFR_TITLE = "42";
export const ECFR_PART = "493";
export const ECFR_SUBPART = "I";

/** The part of fetch this uses, so a test can hand in saved responses. */
export type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface EcfrSubpartIRaw {
  /** title 42's up_to_date_as_of from titles.json (YYYY-MM-DD). */
  asOf: string;
  /** title 42's latest_amended_on from titles.json, for the record. */
  titleLatestAmendedOn: string | null;
  /** The newest amendment date on file for each Subpart I section, from the versions endpoint ("493.931" -> "2024-07-11"). */
  sectionAmendedOn: Record<string, string>;
  /** The Subpart I XML exactly as the full endpoint returned it. */
  xml: string;
  /** The three URLs called, in order. */
  urls: string[];
}

export const ecfrUrls = {
  titles: () => `${ECFR_ORIGIN}/api/versioner/v1/titles.json`,
  versions: (asOf: string) => `${ECFR_ORIGIN}/api/versioner/v1/versions/title-${ECFR_TITLE}.json?part=${ECFR_PART}&subpart=${ECFR_SUBPART}&issue_date%5Blte%5D=${asOf}`,
  full: (asOf: string) => `${ECFR_ORIGIN}/api/versioner/v1/full/${asOf}/title-${ECFR_TITLE}.xml?part=${ECFR_PART}&subpart=${ECFR_SUBPART}`,
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HEADERS = { "User-Agent": "VeritaAssure-clia-limits-check", Accept: "application/json, application/xml" };

async function getText(fetchImpl: FetchLike, url: string, timeoutMs: number): Promise<string> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { headers: HEADERS, signal: ctl.signal });
    const body = await r.text();
    if (!r.ok) throw new Error(`eCFR answered ${r.status} for ${url.replace(ECFR_ORIGIN, "")}`);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

/** The eCFR's "current as of" date for title 42 and its latest amendment date, from a titles.json body. Throws when it isn't there. */
export function readTitlesJson(body: string): { asOf: string; latestAmendedOn: string | null } {
  const j = JSON.parse(body);
  const t = (Array.isArray(j?.titles) ? j.titles : []).find((x: any) => String(x?.number) === ECFR_TITLE);
  const asOf = String(t?.up_to_date_as_of ?? "");
  if (!DATE.test(asOf)) throw new Error("titles.json has no up_to_date_as_of date for title 42");
  const amended = String(t?.latest_amended_on ?? "");
  return { asOf, latestAmendedOn: DATE.test(amended) ? amended : null };
}

/** The newest amendment date of each section in a versions body ("493.931" -> "2024-07-11"). Removed versions count: a removal is a change. */
export function readVersionsJson(body: string): Record<string, string> {
  const j = JSON.parse(body);
  if (!Array.isArray(j?.content_versions)) throw new Error("versions answer has no content_versions list");
  const out: Record<string, string> = {};
  for (const v of j.content_versions) {
    if (v?.type !== "section") continue;
    const id = String(v.identifier ?? "");
    const d = String(v.amendment_date ?? v.date ?? "");
    if (!id || !DATE.test(d)) continue;
    if (!out[id] || d > out[id]) out[id] = d;
  }
  return out;
}

/** Calls the three documented endpoints and returns what they said. Throws on a non-2xx answer, a timeout or a body it can't read. */
export async function fetchEcfrSubpartI(fetchImpl: FetchLike = fetch as unknown as FetchLike, timeoutMs = 60000): Promise<EcfrSubpartIRaw> {
  const urls: string[] = [];
  const titlesUrl = ecfrUrls.titles();
  urls.push(titlesUrl);
  const { asOf, latestAmendedOn } = readTitlesJson(await getText(fetchImpl, titlesUrl, timeoutMs));
  const versionsUrl = ecfrUrls.versions(asOf);
  urls.push(versionsUrl);
  const sectionAmendedOn = readVersionsJson(await getText(fetchImpl, versionsUrl, timeoutMs));
  const fullUrl = ecfrUrls.full(asOf);
  urls.push(fullUrl);
  const xml = await getText(fetchImpl, fullUrl, timeoutMs);
  if (!/<DIV8\b/i.test(xml)) throw new Error("the Subpart I XML holds no sections");
  return { asOf, titleLatestAmendedOn: latestAmendedOn, sectionAmendedOn, xml, urls };
}
