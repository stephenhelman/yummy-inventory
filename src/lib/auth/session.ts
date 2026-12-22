import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import type { PrismaClient, Role } from "@/generated/prisma/client";
import { fromStoreLocal, STORE_TZ } from "@/lib/time";
import { toZonedTime } from "date-fns-tz";
import type { DbClient } from "./audit";
import { cookieSecure } from "./env";

// Sessions: 32 random bytes, stored only as a SHA-256 hash. Not inventory-specific.
// Expiry: STAFF absolute at the next 4:00 AM store time. MANAGER/OWNER idle 30 min
// (from lastSeenAt) plus absolute 12 h. Session.expiresAt is always the ABSOLUTE expiry.

export const SESSION_COOKIE = "session";
export const SESSION_IDLE_MINUTES = 30; // MANAGER and OWNER only
export const SESSION_ABSOLUTE_HOURS = 12; // MANAGER and OWNER
export const STAFF_CUTOFF_HOUR = 4; // store time
export const SESSION_COOKIE_GRACE_HOURS = 48; // cookie outlives the session for offline sync (Sprint 6)
export const TOUCH_THROTTLE_SECONDS = 60;

/** Absolute expiry for a session created at `now`. */
export function computeExpiry(role: Role, now: Date = new Date()): Date {
  if (role !== "STAFF") return new Date(now.getTime() + SESSION_ABSOLUTE_HOURS * 3_600_000);

  // The next 4:00 AM store time strictly after `now`.
  const z = toZonedTime(now, STORE_TZ);
  const today4 = fromStoreLocal(z.getFullYear(), z.getMonth() + 1, z.getDate(), STAFF_CUTOFF_HOUR, 0);
  if (today4.getTime() > now.getTime()) return today4;
  return fromStoreLocal(z.getFullYear(), z.getMonth() + 1, z.getDate() + 1, STAFF_CUTOFF_HOUR, 0);
}

export function generateSessionToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Insert a session. Older live sessions on the same device are revoked (no session fixation, no pile-up). */
export async function createSession(
  tx: DbClient,
  input: { userId: string; deviceId: string; role: Role; now?: Date },
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const now = input.now ?? new Date();
  const { token, tokenHash } = generateSessionToken();
  const expiresAt = computeExpiry(input.role, now);

  await tx.session.updateMany({
    where: { deviceId: input.deviceId, revokedAt: null },
    data: { revokedAt: now },
  });
  const session = await tx.session.create({
    data: {
      userId: input.userId,
      deviceId: input.deviceId,
      tokenHash,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
    },
  });
  return { token, sessionId: session.id, expiresAt };
}

export interface SessionRow {
  id: string;
  deviceId: string;
  lastSeenAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  user: {
    id: string;
    storeId: string;
    name: string;
    role: Role;
    locale: string;
    active: boolean;
  };
  device: { revokedAt: Date | null };
}

/** One query: the session joined to its user and device. Role and active are read fresh every time. */
export async function loadSessionByToken(client: DbClient, token: string): Promise<SessionRow | null> {
  if (!token) return null;
  return client.session.findUnique({
    where: { tokenHash: hashToken(token) },
    select: {
      id: true,
      deviceId: true,
      lastSeenAt: true,
      expiresAt: true,
      revokedAt: true,
      user: { select: { id: true, storeId: true, name: true, role: true, locale: true, active: true } },
      device: { select: { revokedAt: true } },
    },
  });
}

export type SessionFailure = "REVOKED" | "EXPIRED" | "IDLE" | "USER_INACTIVE" | "DEVICE_REVOKED";
export type SessionCheck = { live: true } | { live: false; reason: SessionFailure };

/** Pure liveness rules. Sprint 6's sync route will apply its own grace rule on top of loadSessionByToken. */
export function isSessionLive(row: SessionRow, now: Date = new Date()): SessionCheck {
  if (row.revokedAt) return { live: false, reason: "REVOKED" };
  if (!row.user.active) return { live: false, reason: "USER_INACTIVE" };
  if (row.device.revokedAt) return { live: false, reason: "DEVICE_REVOKED" };
  if (row.expiresAt.getTime() <= now.getTime()) return { live: false, reason: "EXPIRED" };
  if (row.user.role !== "STAFF") {
    const idleMs = SESSION_IDLE_MINUTES * 60_000;
    if (now.getTime() - row.lastSeenAt.getTime() > idleMs) return { live: false, reason: "IDLE" };
  }
  return { live: true };
}

/** Bump lastSeenAt at most once a minute, in one conditional statement. */
export async function touchSession(client: DbClient, sessionId: string): Promise<void> {
  await client.$executeRaw`
    UPDATE "Session" SET "lastSeenAt" = now()
    WHERE id = ${sessionId}
      AND "lastSeenAt" < now() - make_interval(secs => ${TOUCH_THROTTLE_SECONDS}::int)`;
}

export async function revokeSession(client: DbClient, sessionId: string, now: Date = new Date()): Promise<void> {
  await client.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: now } });
}

export async function revokeUserSessions(
  client: PrismaClient | DbClient,
  userId: string,
  exceptSessionId?: string,
  now: Date = new Date(),
): Promise<number> {
  const result = await client.session.updateMany({
    where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
    data: { revokedAt: now },
  });
  return result.count;
}

/** Cookie max age is the session expiry plus 48 h, so Sprint 6 can still accept offline counts. */
export function sessionCookieMaxAgeSeconds(expiresAt: Date, now: Date = new Date()): number {
  const seconds = Math.floor((expiresAt.getTime() - now.getTime()) / 1000) + SESSION_COOKIE_GRACE_HOURS * 3600;
  return Math.max(seconds, 0);
}

/** Server actions and route handlers only. */
export async function setSessionCookie(token: string, expiresAt: Date, now: Date = new Date()): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: "lax",
    path: "/",
    maxAge: sessionCookieMaxAgeSeconds(expiresAt, now),
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function readSessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}
