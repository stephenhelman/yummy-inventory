import { captureLocation } from "@/lib/geo/client";
import type { StartResponse, SyncEntry, SyncResponse } from "@/lib/count/contract";
import type { PostOutcome } from "@/lib/count/submit";

export type StartOutcome =
  | { kind: "ok"; geoCheckId: string }
  | { kind: "blocked"; reason: "OUTSIDE" | "DENIED" | "UNAVAILABLE"; detail: string | null }
  | { kind: "signedOut" }
  | { kind: "wrongUser" }
  | { kind: "network" };

/** "Start counting": read the location and let the server judge it. Never throws. */
export async function startCheck(userId: string): Promise<StartOutcome> {
  const geo = await captureLocation();
  try {
    const response = await fetch("/api/counts/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify({ userId, geo }),
    });
    if (response.status === 401) return { kind: "signedOut" };
    if (response.status === 409) return { kind: "wrongUser" };
    if (!response.ok) return { kind: "network" };
    const data = (await response.json()) as StartResponse;
    if (data.allowed && data.geoCheckId) return { kind: "ok", geoCheckId: data.geoCheckId };
    return { kind: "blocked", reason: data.reason as "OUTSIDE" | "DENIED" | "UNAVAILABLE", detail: data.detail };
  } catch {
    return { kind: "network" };
  }
}

/** One batch to /api/counts/sync. Never throws: a lost answer is "network", and resending is safe. */
export async function postCounts(userId: string, entries: SyncEntry[]): Promise<PostOutcome> {
  try {
    const response = await fetch("/api/counts/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify({ userId, entries }),
    });
    if (response.status === 401) return { kind: "signedOut" };
    if (response.status === 409) return { kind: "wrongUser" };
    if (!response.ok) return { kind: "network" };
    return { kind: "ok", results: ((await response.json()) as SyncResponse).results };
  } catch {
    return { kind: "network" };
  }
}
