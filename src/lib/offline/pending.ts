// What is typed on this phone and not yet saved on the server. Sign out asks before leaving, so counts are
// never lost. Sprint 6 (offline queue) replaces the bodies.
import { draftKey, parseDraft } from "@/lib/count/draft";

export async function getPendingCount(userId: string): Promise<number> {
  try {
    return Object.keys(parseDraft(window.localStorage.getItem(draftKey(userId))).entries).length;
  } catch {
    return 0;
  }
}

/** Throw the unsent input away (only after the person has confirmed). */
export async function discardPending(userId: string): Promise<void> {
  try {
    window.localStorage.removeItem(draftKey(userId));
  } catch {
    // nothing stored, nothing to remove
  }
}
