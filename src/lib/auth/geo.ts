import type { Role } from "@/generated/prisma/client";
import type { AuditInput, AuthReason, DbClient } from "./audit";
import { writeAudit } from "./audit";
import { ForbiddenError, type AuthActor } from "./roles";
import {
  MAX_RADIUS_METERS,
  MIN_RADIUS_METERS,
  evaluateFence,
  parseGeoInput,
  type FenceDetail,
  type FenceResult,
  type StoreFence,
} from "@/lib/geo/fence";
import type { PrismaClient } from "@/generated/prisma/client";

// Server side of the geofence (docs/SPRINT_PLAN.md section 4). The browser sends what the phone
// reported; every decision is made here, and none of it trusts a client "inside" flag.

export { MIN_RADIUS_METERS, MAX_RADIUS_METERS };

/** The store's fence, read fresh each time (the Owner can change it, and serverless instances do not share a cache). */
export async function loadStoreFence(client: DbClient, storeId?: string): Promise<StoreFence> {
  const store = await client.store.findFirstOrThrow({
    where: storeId ? { id: storeId } : undefined,
    select: { geoLat: true, geoLng: true, geoRadiusMeters: true },
  });
  return store;
}

/** Evaluate untrusted browser input for a role against the live store fence. */
export async function checkFence(
  client: DbClient,
  args: { role: Role; rawInput: unknown; storeId?: string; now?: Date },
): Promise<FenceResult> {
  return evaluateFence({
    input: parseGeoInput(args.rawInput),
    store: await loadStoreFence(client, args.storeId),
    role: args.role,
    now: args.now,
  });
}

/** The AuthAttempt.reason for a blocked fence result. The log should say exactly why. */
export function authReasonForFence(result: Pick<FenceResult, "reason" | "detail">): AuthReason {
  if (result.reason === "OUTSIDE") return "GEO_OUTSIDE";
  if (result.reason === "DENIED") return "GEO_DENIED";
  switch (result.detail) {
    case "POOR_ACCURACY":
      return "GEO_POOR_ACCURACY";
    case "NOT_CONFIGURED":
      return "GEO_NOT_CONFIGURED";
    case "STALE":
      return "GEO_STALE";
    case "TIMEOUT":
      return "GEO_TIMEOUT";
    case "BAD_INPUT":
      return "GEO_BAD_INPUT";
    default:
      return "GEO_UNAVAILABLE";
  }
}

/** The geo fields of an AuthAttempt row, from a fence result. */
export function attemptGeo(result: FenceResult) {
  return result.fix ? { ...result.fix, inside: result.inside } : null;
}

/** The GeoCheck row for a fence result (needs a session, so it is written once one exists). */
export function geoCheckData(result: FenceResult, ids: { userId: string; sessionId: string }) {
  return {
    userId: ids.userId,
    sessionId: ids.sessionId,
    lat: result.fix?.lat ?? null,
    lng: result.fix?.lng ?? null,
    accuracy: result.fix?.accuracy ?? null,
    insideFence: result.inside,
    reason: result.reason,
    detail: result.detail,
  };
}

export interface CountStartCheck {
  allowed: boolean;
  reason: FenceResult["reason"];
  detail: FenceDetail | null;
  /** Sprint 5 attaches this to each count entry as the last verified fence check. */
  geoCheckId: string;
}

/**
 * The fence check at the start of a count session (Sprint 5 calls this; the count screen is not built yet).
 * Always writes one GeoCheck for the user's current session, allowed or not. STAFF outside the fence,
 * or with location denied or unavailable, are not allowed. MANAGER and OWNER are always allowed
 * (reason EXEMPT, location kept when given).
 */
export async function recordCountStartCheck(
  client: PrismaClient,
  user: { id: string; role: Role; storeId: string },
  sessionId: string,
  rawInput: unknown,
  now: Date = new Date(),
): Promise<CountStartCheck> {
  const result = await checkFence(client, { role: user.role, rawInput, storeId: user.storeId, now });
  const row = await client.geoCheck.create({
    data: geoCheckData(result, { userId: user.id, sessionId }),
    select: { id: true },
  });
  return { allowed: result.allowed, reason: result.reason, detail: result.detail, geoCheckId: row.id };
}

export class GeoSettingsError extends Error {}

/**
 * Set the store's location and radius (OWNER only, audited with before and after). Sprint 4 adds the screen;
 * until then scripts/dev-store-geo.ts calls this on dev.
 */
export async function updateStoreGeo(
  client: PrismaClient,
  actor: AuthActor,
  input: {
    lat: number;
    lng: number;
    radiusMeters: number;
    /** The settings screen passes the Store version it loaded; a mismatch throws StaleStoreError. */
    expectedVersion?: Date;
    /** Set when the numbers came from "Use my current location": kept in the audit row. */
    accuracyMeters?: number;
  },
): Promise<{ lat: number; lng: number; radiusMeters: number; version: string }> {
  if (actor.role !== "OWNER") throw new ForbiddenError("Only the Owner can change the store location.");
  const { lat, lng, radiusMeters } = input;
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new GeoSettingsError("Latitude must be between -90 and 90.");
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) throw new GeoSettingsError("Longitude must be between -180 and 180.");
  if (!Number.isInteger(radiusMeters) || radiusMeters < MIN_RADIUS_METERS || radiusMeters > MAX_RADIUS_METERS) {
    throw new GeoSettingsError(`Radius must be a whole number of meters from ${MIN_RADIUS_METERS} to ${MAX_RADIUS_METERS}.`);
  }

  return client.$transaction(async (tx) => {
    const before = await tx.store.findUnique({
      where: { id: actor.storeId },
      select: { id: true, geoLat: true, geoLng: true, geoRadiusMeters: true },
    });
    if (!before) throw new ForbiddenError("Store not found.");
    const data = { geoLat: lat, geoLng: lng, geoRadiusMeters: radiusMeters };
    if (input.expectedVersion) {
      const done = await tx.store.updateMany({ where: { id: actor.storeId, updatedAt: input.expectedVersion }, data });
      if (done.count === 0) throw new StaleStoreError();
    } else {
      await tx.store.update({ where: { id: actor.storeId }, data });
    }
    const after: Record<string, number> = { lat, lng, radiusMeters };
    if (input.accuracyMeters !== undefined && Number.isFinite(input.accuracyMeters)) {
      after.accuracyMeters = Math.round(input.accuracyMeters);
    }
    const audit: AuditInput = {
      storeId: actor.storeId,
      userId: actor.id,
      action: "store.geo.update",
      entityType: "Store",
      entityId: actor.storeId,
      before: { lat: before.geoLat, lng: before.geoLng, radiusMeters: before.geoRadiusMeters },
      after,
    };
    await writeAudit(tx, audit);
    const fresh = await tx.store.findUniqueOrThrow({ where: { id: actor.storeId }, select: { updatedAt: true } });
    return { lat, lng, radiusMeters, version: fresh.updatedAt.toISOString() };
  });
}

/** Someone else changed the store settings after the form was loaded. */
export class StaleStoreError extends Error {
  constructor() {
    super("The store settings were changed by someone else.");
  }
}
