import { draftKey, parseDraft, type Draft } from "@/lib/count/draft";

// localStorage, keyed by user. Every call is guarded: a private window or a full disk must not break counting.

export function readDraft(userId: string): Draft {
  try {
    return parseDraft(window.localStorage.getItem(draftKey(userId)));
  } catch {
    return parseDraft(null);
  }
}

/** False when the phone would not store it: the screen then warns that closing the app loses input. */
export function writeDraft(userId: string, draft: Draft): boolean {
  try {
    window.localStorage.setItem(draftKey(userId), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

/** A version 4 UUID. randomUUID needs https (or localhost); the fallback covers a plain-http test address. */
export function newClientId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
