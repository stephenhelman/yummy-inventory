import type { Prisma, PrismaClient } from "@/generated/prisma/client";

/** Anything that can run queries: the client or a transaction. */
export type DbClient = PrismaClient | Prisma.TransactionClient;

/** Every login outcome gets an AuthAttempt row with one of these reasons. */
export const AUTH_REASONS = [
  "SUCCESS",
  "WRONG_PIN", // counted toward the lockout
  "LOCKED_NOW", // this wrong PIN triggered the lockout
  "LOCKED", // attempt while locked; not counted
  "UNKNOWN_USER",
  "INACTIVE_USER",
  "BAD_FORMAT",
  "NOT_INSTALLED", // STAFF outside the installed app; not counted
  "DEVICE_LIMIT", // correct PIN, device refused; not counted
  // Geofence (Sprint 3). STAFF only, checked after the PIN and the installed check; none are counted.
  "GEO_OUTSIDE", // reading is outside the fence
  "GEO_DENIED", // location permission denied
  "GEO_UNAVAILABLE", // no fix and no more specific reason
  "GEO_POOR_ACCURACY", // accuracy worse than MAX_ACCURACY_METERS and it would otherwise have passed
  "GEO_NOT_CONFIGURED", // the store has no coordinates yet (fail closed)
  "GEO_STALE", // fix too old or stamped in the future
  "GEO_TIMEOUT", // the browser gave up waiting for a fix
  "GEO_BAD_INPUT", // no reading, or malformed
] as const;
export type AuthReason = (typeof AUTH_REASONS)[number];

export interface AuthAttemptInput {
  storeId: string;
  userId?: string | null;
  deviceIdHash?: string | null;
  success: boolean;
  reason: AuthReason;
  /** The browser's reading, when it was valid. `inside` is the server's verdict, never the client's. */
  geo?: { lat: number; lng: number; accuracy: number; inside: boolean } | null;
}

export async function logAuthAttempt(client: DbClient, input: AuthAttemptInput): Promise<void> {
  await client.authAttempt.create({
    data: {
      storeId: input.storeId,
      userId: input.userId ?? null,
      deviceIdHash: input.deviceIdHash ?? null,
      success: input.success,
      reason: input.reason,
      geoLat: input.geo?.lat ?? null,
      geoLng: input.geo?.lng ?? null,
      geoAccuracy: input.geo?.accuracy ?? null,
      insideFence: input.geo ? input.geo.inside : null,
    },
  });
}

export interface AuditInput {
  storeId: string;
  userId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
}

/** Admin changes write one AuditLog row (append-only; a database trigger blocks edits and deletes). */
export async function writeAudit(client: DbClient, input: AuditInput): Promise<void> {
  await client.auditLog.create({
    data: {
      storeId: input.storeId,
      userId: input.userId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      before: input.before,
      after: input.after,
    },
  });
}
