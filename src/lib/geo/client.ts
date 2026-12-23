// Browser side of the geofence. This only CAPTURES what the phone reports. It does no fence math and
// never learns the store's location or the radius: the server decides (src/lib/geo/fence.ts).
// Sprint 5's count screen calls the same function at the start of a count session.
import type { GeoInput } from "./fence";

/** First try: GPS-grade. Long enough for an iPhone to get a fix, short enough that nobody stares at a spinner. */
export const GEO_TIMEOUT_MS = 12_000;
/** After a timeout, one more try with a coarser (faster) fix. */
export const GEO_RETRY_TIMEOUT_MS = 8_000;

function once(highAccuracy: boolean, timeout: number): Promise<GeolocationPosition | GeolocationPositionError> {
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(resolve, resolve, {
      enableHighAccuracy: highAccuracy,
      timeout,
      // 0 = never accept a cached position. A stale fix from the parking lot must not unlock the shop.
      maximumAge: 0,
    });
  });
}

function toFix(p: GeolocationPosition): GeoInput {
  return {
    kind: "fix",
    lat: p.coords.latitude,
    lng: p.coords.longitude,
    accuracy: p.coords.accuracy,
    // The phone's own timestamp of the fix. The server refuses fixes that are too old.
    timestamp: p.timestamp,
  };
}

function isError(r: GeolocationPosition | GeolocationPositionError): r is GeolocationPositionError {
  return !("coords" in r);
}

/**
 * Ask the browser for the current position. Never throws: every outcome is a GeoInput.
 *   permission denied      -> { kind: "error", error: "DENIED" }
 *   no fix / no API        -> { kind: "error", error: "UNAVAILABLE" }
 *   still nothing after a retry -> { kind: "error", error: "TIMEOUT" }
 */
export async function captureLocation(): Promise<GeoInput> {
  if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
    return { kind: "error", error: "UNAVAILABLE" };
  }
  try {
    let result = await once(true, GEO_TIMEOUT_MS);
    if (isError(result) && result.code === result.TIMEOUT) result = await once(false, GEO_RETRY_TIMEOUT_MS);
    if (!isError(result)) return toFix(result);
    if (result.code === result.PERMISSION_DENIED) return { kind: "error", error: "DENIED" };
    if (result.code === result.TIMEOUT) return { kind: "error", error: "TIMEOUT" };
    return { kind: "error", error: "UNAVAILABLE" };
  } catch {
    return { kind: "error", error: "UNAVAILABLE" };
  }
}

export type PermissionHint = "granted" | "denied" | "prompt" | "unknown";

/**
 * A hint only (the Permissions API is not reliable everywhere, notably in some iOS versions and
 * installed apps). The real signal is the error code from captureLocation().
 */
export async function locationPermissionHint(): Promise<PermissionHint> {
  try {
    if (!navigator.permissions?.query) return "unknown";
    const status = await navigator.permissions.query({ name: "geolocation" });
    return status.state;
  } catch {
    return "unknown";
  }
}
