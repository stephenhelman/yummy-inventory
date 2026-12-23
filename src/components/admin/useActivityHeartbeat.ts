"use client";

import { useEffect } from "react";

// Review sessions can sit on one product for a long time (two people talking it over). The server ends a
// Manager/Owner session after 30 idle minutes, measured from the last request, and typing sends no request.
// This sends a tiny authenticated request (GET /api/me, which refreshes the session) while the screen is
// visible AND there was real input in the last few minutes. A screen left alone does not keep itself alive,
// so the idle timeout still protects an unattended phone. The 12-hour absolute limit is unchanged.

export const ACTIVITY_WINDOW_MS = 5 * 60_000; // input this recent counts as "someone is here"
export const PING_EVERY_MS = 4 * 60_000;
const CHECK_EVERY_MS = 30_000;

export function useActivityHeartbeat(onExpired: () => void) {
  useEffect(() => {
    let lastActivity = Date.now();
    let lastPing = Date.now();
    const mark = () => {
      lastActivity = Date.now();
    };
    const events = ["pointerdown", "keydown", "input", "touchstart", "scroll"] as const;
    for (const e of events) window.addEventListener(e, mark, { passive: true });

    const timer = window.setInterval(async () => {
      const now = Date.now();
      if (document.visibilityState !== "visible") return;
      if (now - lastActivity > ACTIVITY_WINDOW_MS) return;
      if (now - lastPing < PING_EVERY_MS) return;
      lastPing = now;
      try {
        const r = await fetch("/api/me", { cache: "no-store", credentials: "same-origin" });
        if (r.status === 401) onExpired();
      } catch {
        // offline: nothing to do; the next save will say so
      }
    }, CHECK_EVERY_MS);

    return () => {
      window.clearInterval(timer);
      for (const e of events) window.removeEventListener(e, mark);
    };
  }, [onExpired]);
}
