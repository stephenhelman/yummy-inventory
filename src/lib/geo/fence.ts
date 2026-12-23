// Geofence decision (docs/SPRINT_PLAN.md section 4). Pure: no database, no browser.
// The client only sends what the phone reported; this module decides. The client never gets the
// store's coordinates, the radius, or the distance back.

/** A reading with accuracy worse than this is not trusted to place anyone (iOS "approximate", Android coarse, IP-based). */
export const MAX_ACCURACY_METERS = 100;
/** The Owner's store radius, in meters (updateStoreGeo and the settings screen). */
export const MIN_RADIUS_METERS = 25;
export const MAX_RADIUS_METERS = 1000;
/** A fix older than this (by the phone's own timestamp) is refused. Generous: phone clocks drift. */
export const MAX_READING_AGE_MS = 2 * 60 * 1000;
/** A fix stamped further in the future than this is refused. */
export const MAX_READING_FUTURE_MS = 60 * 1000;

const EARTH_RADIUS_METERS = 6_371_008.8;

export type FenceRole = "STAFF" | "MANAGER" | "OWNER";

/** Same values as the GeoReason enum in prisma/schema.prisma. */
export type FenceReason = "OK" | "OUTSIDE" | "DENIED" | "UNAVAILABLE" | "EXEMPT";

/** Stored in GeoCheck.detail; null when `reason` says it all. */
export type FenceDetail = "POOR_ACCURACY" | "NOT_CONFIGURED" | "STALE" | "TIMEOUT" | "BAD_INPUT";

/** What the browser reports. `error` is what the Geolocation API said when there was no fix. */
export type GeoInput =
  | { kind: "fix"; lat: number; lng: number; accuracy: number; timestamp: number }
  | { kind: "error"; error: "DENIED" | "UNAVAILABLE" | "TIMEOUT" };

export interface GeoFix {
  lat: number;
  lng: number;
  accuracy: number;
}

export interface StoreFence {
  geoLat: number | null;
  geoLng: number | null;
  geoRadiusMeters: number;
}

export interface FenceResult {
  reason: FenceReason;
  detail: FenceDetail | null;
  /** True only when the reading is inside the fence (also true for an exempt role that is inside). */
  inside: boolean;
  /** Whether this person may log in / start counting. */
  allowed: boolean;
  /** The reading, when it was numerically valid. Stored with the check even when blocked. Never sent to the client. */
  fix: GeoFix | null;
  /** For logs and tests only. Never send to the client. */
  distanceMeters: number | null;
}

export function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Turn untrusted input (a server action argument) into a GeoInput, or null when it is missing or
 * malformed. A fix is only kept when every number is finite and in range.
 */
export function parseGeoInput(raw: unknown): GeoInput | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.kind === "error") {
    return r.error === "DENIED" || r.error === "UNAVAILABLE" || r.error === "TIMEOUT"
      ? { kind: "error", error: r.error }
      : null;
  }
  if (r.kind === "fix") {
    if (!isNum(r.lat) || !isNum(r.lng) || !isNum(r.accuracy) || !isNum(r.timestamp)) return null;
    if (r.lat < -90 || r.lat > 90 || r.lng < -180 || r.lng > 180 || r.accuracy < 0) return null;
    return { kind: "fix", lat: r.lat, lng: r.lng, accuracy: r.accuracy, timestamp: r.timestamp };
  }
  return null;
}

const blocked = (
  reason: FenceReason,
  detail: FenceDetail | null,
  fix: GeoFix | null,
  distanceMeters: number | null = null,
): FenceResult => ({ reason, detail, inside: false, allowed: false, fix, distanceMeters });

/**
 * Decide the fence for one reading.
 *
 * MANAGER and OWNER are never fenced: reason EXEMPT, always allowed, location kept if valid.
 * STAFF, in order:
 *   store has no coordinates            -> UNAVAILABLE / NOT_CONFIGURED (fail closed)
 *   no input, or malformed              -> UNAVAILABLE / BAD_INPUT
 *   browser said denied                 -> DENIED
 *   browser said unavailable / timeout  -> UNAVAILABLE (detail TIMEOUT for a timeout)
 *   fix older/newer than allowed        -> UNAVAILABLE / STALE
 *   distance - accuracy <= radius       -> OK, unless accuracy > MAX_ACCURACY_METERS
 *   accuracy too poor AND it would have passed -> UNAVAILABLE / POOR_ACCURACY (so the app can say
 *       "step near a window", instead of "you are not at the shop")
 *   otherwise                           -> OUTSIDE
 */
export function evaluateFence(args: {
  input: GeoInput | null;
  store: StoreFence;
  role: FenceRole;
  now?: Date;
}): FenceResult {
  const { input, store, role } = args;
  const nowMs = (args.now ?? new Date()).getTime();
  const configured = store.geoLat !== null && store.geoLng !== null;

  const fix: GeoFix | null =
    input?.kind === "fix" ? { lat: input.lat, lng: input.lng, accuracy: input.accuracy } : null;
  const distance =
    fix && configured ? haversineMeters(fix, { lat: store.geoLat as number, lng: store.geoLng as number }) : null;

  if (role !== "STAFF") {
    const inside = distance !== null && fix !== null && distance - fix.accuracy <= store.geoRadiusMeters;
    return { reason: "EXEMPT", detail: null, inside, allowed: true, fix, distanceMeters: distance };
  }

  if (!configured) return blocked("UNAVAILABLE", "NOT_CONFIGURED", fix);
  if (input === null) return blocked("UNAVAILABLE", "BAD_INPUT", null);
  if (input.kind === "error") {
    if (input.error === "DENIED") return blocked("DENIED", null, null);
    return blocked("UNAVAILABLE", input.error === "TIMEOUT" ? "TIMEOUT" : null, null);
  }

  const age = nowMs - input.timestamp;
  if (age > MAX_READING_AGE_MS || age < -MAX_READING_FUTURE_MS) return blocked("UNAVAILABLE", "STALE", fix, distance);

  const passes = (distance as number) - input.accuracy <= store.geoRadiusMeters;
  if (input.accuracy > MAX_ACCURACY_METERS) {
    return passes
      ? blocked("UNAVAILABLE", "POOR_ACCURACY", fix, distance)
      : blocked("OUTSIDE", null, fix, distance);
  }
  return passes
    ? { reason: "OK", detail: null, inside: true, allowed: true, fix, distanceMeters: distance }
    : blocked("OUTSIDE", null, fix, distance);
}
