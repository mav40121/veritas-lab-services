import { useEffect } from "react";
import { turnstileSiteKeyLooksRight } from "@shared/turnstileSiteKey";

// NL2 (Michael 2026-12-01): POST /api/newsletter/subscribe stores a signup only with a form token from
// GET /api/newsletter/form-token that is at least 3 seconds and under 12 hours old (server/newsletterGuards.ts); without
// one it answers like a real signup and stores nothing. Every form that posts a signup calls useNewsletterFormToken()
// when it renders and sends `formToken: await newsletterFormToken()`. One token serves every form on the page. A failed
// fetch is tried once more at submit and never shows an error: the form behaves as it always has.

const REFRESH_AFTER_MS = 11 * 60 * 60 * 1000; // the server refuses a token at 12 hours
const MIN_AGE_MS = 3 * 1000 + 250; // the server refuses one under 3 seconds; a little over, for the trip back

let held: { token: string; receivedAt: number } | null = null;
let inFlight: Promise<void> | null = null;
let tried = false;
// NL3: the same reply carries the public Cloudflare Turnstile site key (null when Turnstile is off), read at run time.
let turnstileSiteKey: string | null = null;

const fresh = () => !!held && Date.now() - held.receivedAt < REFRESH_AFTER_MS;

function fetchToken(): Promise<void> {
  tried = true;
  inFlight ??= fetch("/api/newsletter/form-token", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d && typeof d.token === "string") {
        held = { token: d.token, receivedAt: Date.now() };
        // NL4: only a key with a Cloudflare site key's shape renders the widget (the server's rule, shared/turnstileSiteKey.ts).
        turnstileSiteKey = turnstileSiteKeyLooksRight(d.turnstileSiteKey) ? d.turnstileSiteKey : null;
      }
    })
    .catch(() => {})
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Fetches a token when the form first renders, unless the page already holds a fresh one. */
export function useNewsletterFormToken(): void {
  useEffect(() => {
    if (!fresh()) void fetchToken();
  }, []);
}

/**
 * The token to send with a signup. Fetches a fresh one when none is held (the first fetch failed) or it is older than
 * 11 hours. A person who submits within 3 seconds of the token arriving waits out the rest, so their signup is stored.
 * Never throws; undefined when no token could be had.
 */
export async function newsletterFormToken(): Promise<string | undefined> {
  if (inFlight) await inFlight;
  if (!fresh()) await fetchToken();
  if (!held) return undefined;
  const wait = MIN_AGE_MS - (Date.now() - held.receivedAt);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  return held.token;
}

/**
 * The Turnstile site key from the last token reply, null when Turnstile is off or no reply has come. Waits for a fetch in
 * flight, and starts one only when none was ever made, so a failed fetch is tried again at submit, not here.
 */
export async function newsletterTurnstileSiteKey(): Promise<string | null> {
  if (!tried) void fetchToken();
  if (inFlight) await inFlight;
  return turnstileSiteKey;
}
