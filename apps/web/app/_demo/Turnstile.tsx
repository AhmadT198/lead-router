"use client";
// Cloudflare Turnstile, ported from ask-your-data (src/components/Turnstile.tsx). Shown only on a public deploy, to a
// visitor without a board yet; most people never see it ("interaction-only"). Remount it (change `key`) to retry.
import { useEffect, useRef } from "react";

declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, opts: Record<string, unknown>) => string; remove: (id?: string) => void };
  }
}

// Local testing (NEXT_PUBLIC_TURNSTILE_TEST=1) uses Cloudflare's published always-pass test site key, which works on
// localhost; the server then checks with the matching test secret (packages/service/src/limits.ts).
export const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_TEST === "1" ? "1x00000000000000000000AA" : (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "");

export function Turnstile({ onToken, onProblem }: { onToken: (t: string | null) => void; onProblem: (why: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!SITE_KEY || !ref.current) return;
    const el = ref.current;
    let gone = false;
    let id: string | undefined;
    const render = () => {
      if (gone || !window.turnstile || id) return;
      id = window.turnstile.render(el, {
        sitekey: SITE_KEY,
        appearance: "interaction-only",
        callback: (t: string) => !gone && onToken(t),
        "expired-callback": () => !gone && onToken(null),
        "error-callback": (code?: string | number) => {
          if (gone) return true;
          onToken(null);
          // https://developers.cloudflare.com/turnstile/troubleshooting/client-side-errors/error-codes/
          const c = String(code ?? "");
          onProblem(c.startsWith("6") ? "The bot check didn't pass. Reload the page to try again."
            : c.startsWith("11") ? "The bot check isn't set up for this address yet, so sending is off for now."
            : "The bot check couldn't start. Check your connection, then reload the page.");
          return true;
        },
      });
    };
    if (window.turnstile) render();
    else {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
      s.async = true;
      s.onload = render;
      s.onerror = () => { s.remove(); if (!gone) onProblem("The bot check couldn't load. A blocker may be stopping challenges.cloudflare.com."); };
      document.head.appendChild(s);
    }
    return () => { gone = true; if (id) window.turnstile?.remove(id); };
  }, [onToken, onProblem]);
  return SITE_KEY ? <div ref={ref} /> : null;
}
