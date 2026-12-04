// server/newsletterGuards.ts
//
// 2026-11-09 (handoff from the SEO session): a Playwright spec posted
// pw-book-<timestamp>@example.com to the LIVE /api/newsletter/subscribe on every
// smoke run, so 914 test rows sat in the live list and each one sent a welcome
// email through Resend from info@. Names reserved by RFC 2606 and RFC 6761 can
// never be a real mailbox, so the endpoint answers success for them and writes
// nothing and sends nothing. The spec keeps proving the endpoint is reachable.

import crypto from "node:crypto";
import { hasCloudflareKeyShape, isCloudflareTestSiteKey, turnstileSiteKeyLooksRight } from "../shared/turnstileSiteKey";

const RESERVED_DOMAINS = ["example.com", "example.net", "example.org"];
const RESERVED_TLDS = ["test", "invalid", "example", "localhost"];

/** True when the address is on a reserved test domain (example.com/.net/.org, or a .test/.invalid/.example/.localhost name). */
export function isReservedTestAddress(email: unknown): boolean {
  if (typeof email !== "string") return false;
  const at = email.lastIndexOf("@");
  if (at < 0) return false;
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/\.+$/, "");
  if (!domain) return false;
  if (RESERVED_DOMAINS.some((d) => domain === d || domain.endsWith("." + d))) return true;
  const tld = domain.split(".").pop() || "";
  return RESERVED_TLDS.includes(tld);
}

// 2026-11-09 (Michael, Q247 = 1): the live list held 118 bot signups from the homepage form, Gmail addresses with
// three or more dots in the local part. Gmail ignores dots, so each one sent our welcome email to a real stranger's
// inbox. Three guards, all used by POST /api/newsletter/subscribe (server/routes.ts):
//   1. a hidden "website" field on every signup form (client/src/components/NewsletterHoneypot.tsx): filled means a bot
//   2. at most NEWSLETTER_SIGNUPS_PER_IP_PER_HOUR accepted attempts per IP per hour, in memory
//   3. the duplicate check compares Gmail addresses the way Gmail delivers them (newsletterDedupeKey)
// tests/integration/newsletter-bot-guard.test.ts pins all three.

/** The hidden form field a person never sees and a form bot fills. Same name as the scheduling page's honeypot. */
export const NEWSLETTER_HONEYPOT_FIELD = "website";

/** True when the hidden field carries anything. The route then answers like a real signup and does nothing. */
export function isHoneypotFilled(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const v = (body as Record<string, unknown>)[NEWSLETTER_HONEYPOT_FIELD];
  if (v == null) return false;
  return String(v).trim() !== "";
}

/** A real person on a shared hospital network makes few signups an hour. */
export const NEWSLETTER_SIGNUPS_PER_IP_PER_HOUR = 5;
const NEWSLETTER_RATE_WINDOW_MS = 60 * 60 * 1000;
const newsletterHits = new Map<string, number[]>();

/**
 * Counts one attempt for this IP and says whether it is allowed. A refused attempt isn't counted, so at most
 * NEWSLETTER_SIGNUPS_PER_IP_PER_HOUR are let through in any hour. In memory: a restart clears it, which is fine for this.
 */
export function newsletterRateLimitOk(ip: string, now: number = Date.now()): boolean {
  const key = ip || "unknown";
  const recent = (newsletterHits.get(key) || []).filter((t) => now - t < NEWSLETTER_RATE_WINDOW_MS);
  if (recent.length >= NEWSLETTER_SIGNUPS_PER_IP_PER_HOUR) {
    newsletterHits.set(key, recent);
    return false;
  }
  recent.push(now);
  newsletterHits.set(key, recent);
  if (newsletterHits.size > 5000) {
    for (const [k, hits] of newsletterHits) {
      if (!hits.some((t) => now - t < NEWSLETTER_RATE_WINDOW_MS)) newsletterHits.delete(k);
    }
  }
  return true;
}

const GMAIL_DOMAINS = ["gmail.com", "googlemail.com"];

/**
 * The key the duplicate check compares. Gmail and Googlemail deliver j.o.h.n+x@gmail.com to john@gmail.com, so for
 * those two domains the dots in the local part and anything from a "+" on are dropped, and googlemail.com reads as
 * gmail.com. Every other address is its own key, as typed (lowercased and trimmed). Only for comparing: the stored
 * address stays as typed.
 */
export function newsletterDedupeKey(email: string): string {
  const typed = String(email || "").toLowerCase().trim();
  const at = typed.lastIndexOf("@");
  if (at < 0) return typed;
  const domain = typed.slice(at + 1).replace(/\.+$/, "");
  if (!GMAIL_DOMAINS.includes(domain)) return typed;
  const local = typed.slice(0, at).split("+")[0].replace(/\./g, "");
  return `${local}@gmail.com`;
}

/** True for an address on gmail.com or googlemail.com, the only domains whose key differs from the address. */
export function isGmailAddress(email: string): boolean {
  const typed = String(email || "").toLowerCase().trim();
  const at = typed.lastIndexOf("@");
  return at >= 0 && GMAIL_DOMAINS.includes(typed.slice(at + 1).replace(/\.+$/, ""));
}

// NL2 (Michael 2026-12-01, option 1, step 2): since 11/25, 457 of 507 signups came through the homepage form, none named,
// one to three an hour from rotating networks, so the per-IP limit never tripped and the hidden field stayed empty: they
// post straight to the API. A signup is stored only with a form token our own page fetched from
// GET /api/newsletter/form-token at least 3 seconds (a person typing an address) and under 12 hours before. The token is
// "<issuedAtMs>.<HMAC-SHA256 over 'nlform:' + issuedAtMs>", keyed with a key derived from the server's JWT_SECRET
// (ADMIN_SECRET if that is unset), so nothing is stored. Anything else gets the same answer a real signup gets and no row,
// as the honeypot does. tests/integration/newsletter-form-token.test.ts pins it.

/** The body field a signup form sends its token in. */
export const NEWSLETTER_FORM_TOKEN_FIELD = "formToken";
/** Younger than this, no person has typed an address yet. */
export const NEWSLETTER_FORM_TOKEN_MIN_AGE_MS = 3 * 1000;
/** At or past this, the token has expired. The forms fetch a fresh one when theirs is older than 11 hours. */
export const NEWSLETTER_FORM_TOKEN_MAX_AGE_MS = 12 * 60 * 60 * 1000;

let processOnlyKey: Buffer | null = null;
function formTokenKey(): Buffer {
  const secret = process.env.JWT_SECRET || process.env.ADMIN_SECRET;
  if (secret) return crypto.createHmac("sha256", secret).update("newsletter-form-token-key").digest();
  // No secret at all (a bare local run): a key for this process only, so a token can't be forged; it stops working at a restart.
  return (processOnlyKey ??= crypto.randomBytes(32));
}

function formTokenSignature(issuedAtMs: string): string {
  return crypto.createHmac("sha256", formTokenKey()).update(`nlform:${issuedAtMs}`).digest("hex");
}

/** A token issued at `now`. Nothing is stored. */
export function issueNewsletterFormToken(now: number = Date.now()): string {
  const issuedAtMs = String(Math.floor(now));
  return `${issuedAtMs}.${formTokenSignature(issuedAtMs)}`;
}

export type NewsletterFormTokenRefusal = "missing" | "malformed" | "tampered" | "tooNew" | "expired";

/** Why a token is refused, or null when it may sign up. */
export function newsletterFormTokenRefusal(token: unknown, now: number = Date.now()): NewsletterFormTokenRefusal | null {
  if (token == null || token === "") return "missing";
  const m = typeof token === "string" ? /^(\d{1,15})\.([0-9a-f]{64})$/.exec(token) : null;
  if (!m) return "malformed";
  if (!crypto.timingSafeEqual(Buffer.from(formTokenSignature(m[1]), "hex"), Buffer.from(m[2], "hex"))) return "tampered";
  const age = now - Number(m[1]);
  if (age < NEWSLETTER_FORM_TOKEN_MIN_AGE_MS) return "tooNew";
  if (age >= NEWSLETTER_FORM_TOKEN_MAX_AGE_MS) return "expired";
  return null;
}

// How many signups the token check let through or refused, by reason, since this process started. Counts only: no
// address, no IP. GET /api/admin/newsletter/guard-counts returns them.
const formTokenCounts: Record<NewsletterFormTokenRefusal | "passed", number> = { passed: 0, missing: 0, malformed: 0, tampered: 0, tooNew: 0, expired: 0 };
const countsSince = new Date().toISOString();

export function countNewsletterFormToken(outcome: NewsletterFormTokenRefusal | null): void {
  formTokenCounts[outcome ?? "passed"]++;
}

// NL3 (Michael 2026-12-03, Q4 option 1): the form token stopped none of the bots (since 00:12Z on 12/3 it passed 122 and
// refused 0; about 4 an hour, no name, mostly real people's addresses). They load our page in a real browser and get a
// token. Cloudflare Turnstile, Cloudflare's free bot check, runs in the page (client/src/components/NewsletterTurnstile.tsx); the
// form sends its answer as turnstileToken and this asks Cloudflare's siteverify whether it passed, for this widget action
// on our own host. On only when TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are both set and both have a Cloudflare key's
// shape (NL4, shared/turnstileSiteKey.ts); otherwise the check is skipped and the forms render as before. The
// secret goes nowhere but the body of the siteverify POST: never logged, never in a reply. Anything but a pass (no token,
// a failed one, another action or host, Cloudflare unreachable) gets the same answer a real signup gets and no row, as
// the guards above. tests/integration/newsletter-turnstile.test.ts pins it.

/** The body field a signup form sends its Turnstile answer in. */
export const NEWSLETTER_TURNSTILE_FIELD = "turnstileToken";
/** The action every signup widget renders with; a token made for another action is refused. */
export const NEWSLETTER_TURNSTILE_ACTION = "newsletter";
/** Cloudflare doesn't answer within this, the signup is refused as unreachable. */
export const NEWSLETTER_TURNSTILE_TIMEOUT_MS = 5000;
const TURNSTILE_HOSTS = ["www.veritaslabservices.com", "veritaslabservices.com"];
const TURNSTILE_LOCAL_HOSTS = ["localhost", "127.0.0.1"]; // only when NODE_ENV isn't production
const CLOUDFLARE_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
let siteverifyUrl = CLOUDFLARE_SITEVERIFY_URL;

/** Tests point the check at a local stand-in for Cloudflare. Null puts Cloudflare's own URL back. */
export function setTurnstileSiteverifyUrl(url: string | null): void {
  siteverifyUrl = url || CLOUDFLARE_SITEVERIFY_URL;
}

// Cloudflare's published test secrets (developers.cloudflare.com/turnstile/troubleshooting/testing). They accept only
// Cloudflare's dummy token, and their answer has no action and the hostname example.com, so with one of them the action and
// hostname checks are skipped: that is the only way a local build on the test keys can store a row. The boot line says so.
const CLOUDFLARE_TEST_SECRETS = new Set([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
]);
/**
 * True when the value can be a Turnstile secret: Cloudflare's key shape (shared/turnstileSiteKey.ts) or one of the
 * published test secrets. Server only, and never logs the value. A secret that isn't one would have Cloudflare fail every
 * token, so every signup would be refused as failed (NL4, the same paste error as the site key's on 12/3).
 */
export function turnstileSecretLooksRight(secret: unknown): boolean {
  if (typeof secret !== "string") return false;
  return hasCloudflareKeyShape(secret) || CLOUDFLARE_TEST_SECRETS.has(secret);
}

/** Why Turnstile is off: a key unset, or a key that doesn't look like one (NL4; the site key's named first). Never a value. */
export type TurnstileOffReason = "keys_unset" | "site_key_bad_shape" | "secret_key_bad_shape";

type TurnstileState = {
  keys: { siteKey: string; secret: string } | null;
  offReason: TurnstileOffReason | null;
  siteKeyBad: boolean;
  secretBad: boolean;
};

// Read at every request, so a key set or removed in Railway takes effect at the restart with no rebuild. NL4
// (2026-12-04): a site key or secret without a Cloudflare key's shape (shared/turnstileSiteKey.ts; production's site key
// held the text "TURNSTILE_SITE_KEY" on 12/3) counts as unset, so the forms render as before and signups are stored.
function turnstileState(): TurnstileState {
  const siteKey = (process.env.TURNSTILE_SITE_KEY || "").trim();
  const secret = (process.env.TURNSTILE_SECRET_KEY || "").trim();
  if (!siteKey || !secret) return { keys: null, offReason: "keys_unset", siteKeyBad: false, secretBad: false };
  const siteKeyBad = !turnstileSiteKeyLooksRight(siteKey);
  const secretBad = !turnstileSecretLooksRight(secret);
  if (siteKeyBad) return { keys: null, offReason: "site_key_bad_shape", siteKeyBad, secretBad };
  if (secretBad) return { keys: null, offReason: "secret_key_bad_shape", siteKeyBad, secretBad };
  return { keys: { siteKey, secret }, offReason: null, siteKeyBad, secretBad };
}

function turnstileKeys(): { siteKey: string; secret: string } | null {
  return turnstileState().keys;
}

/** The public site key the signup forms render the widget with (GET /api/newsletter/form-token), or null when off. */
export function turnstileSiteKey(): string | null {
  return turnstileKeys()?.siteKey ?? null;
}

/** One line for the boot log: on or off, and whether the keys are Cloudflare's test keys. Never a key value. */
export function turnstileBootLine(): string {
  const { keys, siteKeyBad, secretBad } = turnstileState();
  if (siteKeyBad && secretBad) return "[newsletter] Turnstile site key and secret key don't look like Cloudflare keys; Turnstile is off: signups skip the Cloudflare check";
  if (siteKeyBad) return "[newsletter] Turnstile site key doesn't look like a Cloudflare site key; Turnstile is off: signups skip the Cloudflare check";
  if (secretBad) return "[newsletter] Turnstile secret key doesn't look like a Cloudflare secret key; Turnstile is off: signups skip the Cloudflare check";
  if (!keys) return "[newsletter] Turnstile is off (TURNSTILE_SITE_KEY or TURNSTILE_SECRET_KEY unset): signups skip the Cloudflare check";
  const testSecret = CLOUDFLARE_TEST_SECRETS.has(keys.secret);
  const testSite = isCloudflareTestSiteKey(keys.siteKey);
  if (testSecret !== testSite) return "[newsletter] Turnstile is on, but one key is a Cloudflare test key and the other is not: no signup will pass";
  if (testSecret) return "[newsletter] Turnstile is on with Cloudflare's test keys: the dummy token passes, so this is for local testing only";
  return "[newsletter] Turnstile is on: signups need a Cloudflare Turnstile pass";
}

export type NewsletterTurnstileOutcome = "passed" | "missing" | "failed" | "wrongAction" | "wrongHost" | "unreachable";

/**
 * Null when Turnstile is off. Otherwise asks Cloudflare's siteverify about the form's token (5-second timeout) and says
 * whether it passed or why not. Never throws, and sends nothing but the secret and the token (no IP).
 */
export async function checkNewsletterTurnstile(token: unknown): Promise<NewsletterTurnstileOutcome | null> {
  const keys = turnstileKeys();
  if (!keys) return null;
  if (typeof token !== "string" || token.trim() === "") return "missing";
  if (token.length > 2048) return "failed"; // Cloudflare's own limit on a token
  let data: any = null;
  try {
    const r = await fetch(siteverifyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret: keys.secret, response: token }).toString(),
      signal: AbortSignal.timeout(NEWSLETTER_TURNSTILE_TIMEOUT_MS),
    });
    data = await r.json().catch(() => null);
  } catch {
    return "unreachable";
  }
  if (!data || typeof data.success !== "boolean") return "unreachable";
  if (data.success !== true) return "failed";
  if (CLOUDFLARE_TEST_SECRETS.has(keys.secret)) return "passed";
  if (data.action !== NEWSLETTER_TURNSTILE_ACTION) return "wrongAction";
  const host = String(data.hostname || "").toLowerCase();
  const hosts = process.env.NODE_ENV === "production" ? TURNSTILE_HOSTS : [...TURNSTILE_HOSTS, ...TURNSTILE_LOCAL_HOSTS];
  if (!hosts.includes(host)) return "wrongHost";
  return "passed";
}

// Like the form token counts: by outcome since this process started, no address, no IP, no token.
const turnstileCounts: Record<NewsletterTurnstileOutcome, number> = { passed: 0, missing: 0, failed: 0, wrongAction: 0, wrongHost: 0, unreachable: 0 };

export function countNewsletterTurnstile(outcome: NewsletterTurnstileOutcome): void {
  turnstileCounts[outcome]++;
}

export function newsletterGuardCounts() {
  const refused = Object.entries(formTokenCounts).filter(([k]) => k !== "passed").reduce((n, [, v]) => n + v, 0);
  const turnstileRefused = Object.entries(turnstileCounts).filter(([k]) => k !== "passed").reduce((n, [, v]) => n + v, 0);
  const { keys, offReason } = turnstileState();
  return {
    since: countsSince,
    formToken: { ...formTokenCounts, refused },
    // reason: null when on, else keys_unset, site_key_bad_shape or secret_key_bad_shape (NL4); never a key value.
    turnstile: { on: keys !== null, reason: offReason, ...turnstileCounts, refused: turnstileRefused },
  };
}
