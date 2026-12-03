import { useCallback, useEffect, useRef, useState } from "react";
import { newsletterTurnstileSiteKey } from "@/lib/newsletterFormToken";

// NL3 (Michael 2026-12-03, Q4 option 1): Cloudflare Turnstile on every form that posts a newsletter signup. The bots load
// our page in a real browser, so the form token alone stopped none of them. When GET /api/newsletter/form-token gives a
// site key (Turnstile is on), the form renders Cloudflare's widget in place: most people see nothing
// (appearance "interaction-only"); when Cloudflare wants a click, the widget shows where <NewsletterTurnstile> sits. Submit
// sends `turnstileToken: await turnstile.token()`, which waits for the widget's answer, and calls turnstile.reset() after
// the post (a token is good once). The script loads only when a form with a slot renders and a key is set. If it fails to
// load or the widget errors, the post goes without a token and the server decides (server/newsletterGuards.ts). With no
// key, nothing loads and nothing renders: the form is as it was. A new form that posts a signup uses this too.

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
// The widget neither answered nor asked for a click in this long while a person waited: send without a token.
const QUIET_WAIT_MS = 20 * 1000;

type TurnstileApi = {
  render(el: HTMLElement, options: Record<string, unknown>): string | null | undefined;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptLoad: Promise<TurnstileApi | null> | null = null;

function loadTurnstile(): Promise<TurnstileApi | null> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptLoad ??= new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = SCRIPT_SRC;
    s.async = true;
    s.onload = () => resolve(window.turnstile ?? null);
    s.onerror = () => {
      s.remove();
      scriptLoad = null; // the next form or submit may try again
      resolve(null);
    };
    document.head.appendChild(s);
  });
  return scriptLoad;
}

export type NewsletterTurnstileHandle = {
  /** Callback ref for the element the widget renders into (<NewsletterTurnstile turnstile={...} />). */
  slotRef: (el: HTMLDivElement | null) => void;
  /** True once Cloudflare has asked this visitor for a click, so the slot takes room. */
  shown: boolean;
  /** The widget's token, waiting for it (and for a click when Cloudflare asks); undefined when Turnstile is off or failed. */
  token: () => Promise<string | undefined>;
  /** After each post: the token is spent, so the widget runs again for the next one. */
  reset: () => void;
};

export function useNewsletterTurnstile(): NewsletterTurnstileHandle {
  const [shown, setShown] = useState(false);
  const st = useRef({
    el: null as HTMLDivElement | null,
    api: null as TurnstileApi | null,
    widgetId: null as string | null,
    rendering: null as Promise<void> | null,
    token: null as string | null,
    errored: false,
    interactive: false,
    changedAt: Date.now(),
    waiters: [] as Array<() => void>,
  }).current;

  const wake = useCallback(() => {
    const waiting = st.waiters;
    st.waiters = [];
    waiting.forEach((resolve) => resolve());
  }, [st]);

  const removeWidget = useCallback(() => {
    if (st.api && st.widgetId) {
      try {
        st.api.remove(st.widgetId);
      } catch {
        // already gone
      }
    }
    st.widgetId = null;
    st.token = null;
    wake();
  }, [st, wake]);

  const ensureRendered = useCallback(async () => {
    if (st.widgetId || !st.el) return;
    st.rendering ??= (async () => {
      const siteKey = await newsletterTurnstileSiteKey();
      if (!siteKey || !st.el) return;
      const api = await loadTurnstile();
      const el = st.el;
      if (!api || !el || !el.isConnected || st.widgetId) return;
      st.api = api;
      const changed = () => {
        st.changedAt = Date.now();
        wake();
      };
      try {
        st.widgetId =
          api.render(el, {
            sitekey: siteKey,
            action: "newsletter",
            appearance: "interaction-only",
            theme: "auto",
            callback: (token: string) => {
              st.token = token;
              st.errored = false;
              st.interactive = false;
              changed();
            },
            "expired-callback": () => {
              st.token = null;
              changed();
            },
            "timeout-callback": () => {
              st.token = null;
              st.interactive = false;
              changed();
            },
            "error-callback": () => {
              st.token = null;
              st.errored = true;
              st.interactive = false;
              changed();
            },
            "before-interactive-callback": () => {
              st.interactive = true;
              setShown(true);
              changed();
            },
            "after-interactive-callback": () => {
              st.interactive = false;
              changed();
            },
          }) ?? null;
        st.changedAt = Date.now();
      } catch {
        st.widgetId = null;
      }
    })().finally(() => {
      st.rendering = null;
    });
    await st.rendering;
  }, [st, wake]);

  const slotRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (el === st.el) return;
      if (st.el) removeWidget();
      st.el = el;
      if (el) void ensureRendered();
    },
    [st, removeWidget, ensureRendered],
  );

  useEffect(() => () => removeWidget(), [removeWidget]);

  const token = useCallback(async (): Promise<string | undefined> => {
    // A key that only arrived with the form token fetched at submit renders the widget now. A script that hangs doesn't hold the post.
    const rendering = st.rendering ?? ensureRendered();
    await Promise.race([rendering, new Promise((resolve) => setTimeout(resolve, QUIET_WAIT_MS))]);
    if (!st.widgetId) return undefined;
    while (!st.token && !st.errored && st.widgetId) {
      if (!st.interactive && Date.now() - st.changedAt >= QUIET_WAIT_MS) break;
      await new Promise<void>((resolve) => {
        st.waiters.push(resolve);
        setTimeout(resolve, 1000);
      });
    }
    // A token is good once: a second submit before reset() waits for the widget's next one rather than resending this.
    const answer = st.token ?? undefined;
    st.token = null;
    return answer;
  }, [st, ensureRendered]);

  const reset = useCallback(() => {
    st.token = null;
    st.errored = false;
    st.changedAt = Date.now();
    if (st.api && st.widgetId) {
      try {
        st.api.reset(st.widgetId);
      } catch {
        // the next submit sends without a token; the server decides
      }
    }
  }, [st]);

  return { slotRef, shown, token, reset };
}

/** Where the widget shows when Cloudflare asks for a click. Takes no room until then. */
export function NewsletterTurnstile({ turnstile, className = "" }: { turnstile: NewsletterTurnstileHandle; className?: string }) {
  return (
    <div
      ref={turnstile.slotRef}
      className={turnstile.shown ? `flex ${className}` : ""}
      data-testid="newsletter-turnstile"
    />
  );
}
