import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient, Role } from "@/generated/prisma/client";
import { writeAudit, type DbClient } from "./audit";
import { cookieSecure } from "./env";
import { ForbiddenError, canManage, type AuthActor } from "./roles";

// A device is a browser (or installed app) holding the `device` cookie: a random 256-bit ID.
// Only its SHA-256 hash is stored. Not inventory-specific, so a time clock can reuse it later.

export const DEVICE_COOKIE = "device";
export const DEVICE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** STAFF: one device. MANAGER and OWNER: up to three. */
export function deviceLimitFor(role: Role): number {
  return role === "STAFF" ? 1 : 3;
}

export function newDeviceId(): string {
  return randomBytes(32).toString("base64url");
}

export function hashDeviceId(deviceId: string): string {
  return createHash("sha256").update(deviceId).digest("hex");
}

/** Short hint for managers, from the User-Agent. Not used for any decision. */
export function deviceLabel(userAgent: string | null | undefined, installed: boolean): string {
  const ua = userAgent ?? "";
  let platform = "Unknown device";
  if (/iPhone/i.test(ua)) platform = "iPhone";
  else if (/iPad/i.test(ua)) platform = "iPad";
  else if (/Android/i.test(ua)) platform = "Android";
  else if (/Macintosh/i.test(ua)) platform = "Mac";
  else if (/Windows/i.test(ua)) platform = "Windows";
  else if (/Linux/i.test(ua)) platform = "Linux";
  return `${platform} · ${installed ? "installed app" : "browser"}`;
}

/** Existing device ID from the cookie, or null. */
export async function readDeviceId(): Promise<string | null> {
  const value = (await cookies()).get(DEVICE_COOKIE)?.value;
  return value && value.length >= 32 ? value : null;
}

/**
 * Read the device cookie or create it. Cookies can only be written in a server action or
 * route handler, never while rendering a page.
 */
export async function ensureDeviceCookie(): Promise<{ deviceId: string; deviceIdHash: string; created: boolean }> {
  const existing = await readDeviceId();
  if (existing) return { deviceId: existing, deviceIdHash: hashDeviceId(existing), created: false };

  const deviceId = newDeviceId();
  (await cookies()).set(DEVICE_COOKIE, deviceId, {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: "lax",
    path: "/",
    maxAge: DEVICE_COOKIE_MAX_AGE,
  });
  return { deviceId, deviceIdHash: hashDeviceId(deviceId), created: true };
}

export type BindResult =
  | { ok: true; deviceId: string; newlyBound: boolean }
  | { ok: false; reason: "DEVICE_LIMIT" };

/**
 * Bind this device to the user, or accept it if already bound.
 * The caller MUST already hold the user row lock (SELECT ... FOR UPDATE in the same
 * transaction) so two simultaneous first logins cannot both bind.
 */
export async function bindDevice(
  tx: DbClient,
  user: { id: string; role: Role },
  deviceIdHash: string,
  label: string,
  now: Date = new Date(),
): Promise<BindResult> {
  const existing = await tx.device.findUnique({
    where: { userId_deviceIdHash: { userId: user.id, deviceIdHash } },
  });

  if (existing && !existing.revokedAt) {
    await tx.device.update({ where: { id: existing.id }, data: { lastSeenAt: now, label } });
    return { ok: true, deviceId: existing.id, newlyBound: false };
  }

  const active = await tx.device.count({ where: { userId: user.id, revokedAt: null } });
  if (active >= deviceLimitFor(user.role)) return { ok: false, reason: "DEVICE_LIMIT" };

  if (existing) {
    // A reset device on the same phone: reuse the row (the unique key forbids a second one).
    await tx.device.update({
      where: { id: existing.id },
      data: { revokedAt: null, boundAt: now, lastSeenAt: now, label },
    });
    return { ok: true, deviceId: existing.id, newlyBound: true };
  }

  const created = await tx.device.create({
    data: { userId: user.id, deviceIdHash, label, boundAt: now, lastSeenAt: now },
  });
  return { ok: true, deviceId: created.id, newlyBound: true };
}

/**
 * Manager or Owner resets a user's device binding: every device and every live session is
 * revoked, so the user can bind a new phone. MANAGER may reset STAFF only. No UI until Sprint 4.
 */
export async function resetUserDevices(
  client: PrismaClient,
  actor: AuthActor,
  targetUserId: string,
  now: Date = new Date(),
): Promise<{ devicesRevoked: number; sessionsRevoked: number }> {
  return client.$transaction(async (tx) => {
    const target = await tx.user.findFirst({
      where: { id: targetUserId, storeId: actor.storeId },
      select: { id: true, role: true },
    });
    if (!target) throw new ForbiddenError("User not found.");
    if (!canManage(actor.role, target.role)) throw new ForbiddenError("You cannot manage this user.");

    const devices = await tx.device.updateMany({
      where: { userId: target.id, revokedAt: null },
      data: { revokedAt: now },
    });
    const sessions = await tx.session.updateMany({
      where: { userId: target.id, revokedAt: null },
      data: { revokedAt: now },
    });
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: "device.reset",
      entityType: "User",
      entityId: target.id,
      after: { devicesRevoked: devices.count, sessionsRevoked: sessions.count },
    });
    return { devicesRevoked: devices.count, sessionsRevoked: sessions.count };
  });
}
