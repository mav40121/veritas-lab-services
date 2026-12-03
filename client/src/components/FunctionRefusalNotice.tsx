// client/src/components/FunctionRefusalNotice.tsx
//
// B24 (2026-12-03): the screens' half of the export, import and delete switches (shared/functionPermissions.ts). Mounted once
// at the app root. It does two things:
//   1. Hides the controls this person can't use in the lab they're working in: every element marked data-fn="export",
//      data-fn="import" or data-fn="delete" is hidden by one CSS rule (index.css) keyed on <html data-functions-off="...">.
//   2. Says why when a request is refused anyway (a control with no mark, an older tab): any API answer with the
//      X-Function-Refused header, from apiRequest or a plain fetch, opens a short notice with the reason. It isn't a toast, so
//      a screen's own error toast doesn't replace it.

import { useEffect, useState } from "react";
import { Ban, X } from "lucide-react";
import { useFunctionsOff } from "@/hooks/useFunctionsOff";
import { FUNCTION_KEYS, FUNCTION_LABELS, FUNCTION_REFUSED_HEADER, functionRefusedMessage, type FunctionKey } from "@shared/functionPermissions";

export const FUNCTION_REFUSED_EVENT = "veritas:function-refused";

if (typeof window !== "undefined" && !(window as any).__veritasFunctionFetchHook) {
  (window as any).__veritasFunctionFetchHook = true;
  const original = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const res = await original(...args);
    const fn = res.status === 403 ? res.headers.get(FUNCTION_REFUSED_HEADER) : null;
    if (fn && (FUNCTION_KEYS as readonly string[]).includes(fn)) window.dispatchEvent(new CustomEvent(FUNCTION_REFUSED_EVENT, { detail: fn }));
    return res;
  };
}

export function FunctionRefusalNotice() {
  const off = useFunctionsOff();
  const offKey = [...off].join(" ");
  const [refused, setRefused] = useState<FunctionKey | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (offKey) root.setAttribute("data-functions-off", offKey);
    else root.removeAttribute("data-functions-off");
    return () => root.removeAttribute("data-functions-off");
  }, [offKey]);

  useEffect(() => {
    const onRefused = (e: Event) => setRefused((e as CustomEvent<FunctionKey>).detail);
    window.addEventListener(FUNCTION_REFUSED_EVENT, onRefused);
    return () => window.removeEventListener(FUNCTION_REFUSED_EVENT, onRefused);
  }, []);

  useEffect(() => {
    if (!refused) return;
    const t = setTimeout(() => setRefused(null), 12000);
    return () => clearTimeout(t);
  }, [refused]);

  if (!refused) return null;
  return (
    <div role="alert" data-testid="function-refused-notice"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[100] w-[calc(100%-2rem)] max-w-md rounded-md border border-border bg-background text-foreground shadow-lg p-3">
      <div className="flex items-start gap-2">
        <Ban size={18} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="flex-1 text-sm">
          <div className="font-semibold">{FUNCTION_LABELS[refused]}: turned off for you</div>
          <p className="mt-0.5 text-muted-foreground" data-testid="function-refused-text">{functionRefusedMessage(refused)}</p>
        </div>
        <button type="button" aria-label="Close" className="shrink-0 text-muted-foreground hover:text-foreground" onClick={() => setRefused(null)} data-testid="function-refused-close">
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
