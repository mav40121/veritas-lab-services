// shared/turnstileSiteKey.ts
//
// NL4 (2026-12-04): what a Cloudflare Turnstile site key has to look like before the newsletter bot check turns on.
// On 2026-12-03 production's TURNSTILE_SITE_KEY held the text "TURNSTILE_SITE_KEY" (the name pasted as the value). NL3 read
// "set" as "on", so every signup form rendered the widget with a key Cloudflare rejects, the widget errored in every
// browser, signups posted with no token, the server refused them as missing, and the form still said subscribed. Real
// signups were lost until the value was corrected on 2026-12-04. Now a site key counts only when it has the shape of a
// Cloudflare site key ("0x4" and at least 16 more of A-Z, a-z, 0-9, _ or -) or is one of Cloudflare's published test site
// keys (developers.cloudflare.com/turnstile/troubleshooting/testing); anything else is treated as unset. The server
// (server/newsletterGuards.ts turnstileKeys) and the signup forms (client/src/lib/newsletterFormToken.ts) both ask this.
// The secret key has the same shape and is checked on the server only (newsletterGuards.ts turnstileSecretLooksRight).

const CLOUDFLARE_KEY_SHAPE = /^0x4[A-Za-z0-9_-]{16,}$/;
const CLOUDFLARE_TEST_SITE_KEY = /^[123]x0{20}(AA|AB|BB|FF)$/;

/** True when the value has the shape of a Cloudflare Turnstile key, site or secret: "0x4" and at least 16 of [A-Za-z0-9_-]. */
export function hasCloudflareKeyShape(value: string): boolean {
  return CLOUDFLARE_KEY_SHAPE.test(value);
}

/** True for one of Cloudflare's published test site keys (1x00000000000000000000AA and its family). */
export function isCloudflareTestSiteKey(siteKey: string): boolean {
  return CLOUDFLARE_TEST_SITE_KEY.test(siteKey);
}

/** True when the value can be a Turnstile site key: Cloudflare's shape or a published test key. Never logs the value. */
export function turnstileSiteKeyLooksRight(siteKey: unknown): siteKey is string {
  if (typeof siteKey !== "string") return false;
  return hasCloudflareKeyShape(siteKey) || isCloudflareTestSiteKey(siteKey);
}
