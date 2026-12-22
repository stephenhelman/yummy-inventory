import bcrypt from "bcryptjs";
import type { Role } from "@/generated/prisma/client";
import { writeAudit, type DbClient } from "./audit";
import { ForbiddenError, canManage, type AuthActor } from "./roles";

// Format rules, hashing, verification and the atomic lockout.
// Functions that touch the database take the client (or a transaction) as an argument.

/** bcrypt work factor. The cost is stored inside each hash, so it can be raised later. */
export const PIN_BCRYPT_COST = 12;

export type PinFormatError = "NOT_DIGITS" | "WRONG_LENGTH" | "ALL_SAME" | "SEQUENCE";
export type PinFormatResult = { ok: true } | { ok: false; error: PinFormatError };

/** STAFF use 4 digits; MANAGER and OWNER use 6. */
export function pinLengthFor(role: Role): number {
  return role === "STAFF" ? 4 : 6;
}

/** True when every digit is one more (or one less) than the previous: 1234, 654321. */
function isStraightSequence(pin: string): boolean {
  const digits = [...pin].map(Number);
  const step = digits[1] - digits[0];
  if (step !== 1 && step !== -1) return false;
  return digits.every((d, i) => i === 0 || d - digits[i - 1] === step);
}

export function validatePinFormat(pin: string, role: Role): PinFormatResult {
  if (!/^\d+$/.test(pin)) return { ok: false, error: "NOT_DIGITS" };
  if (pin.length !== pinLengthFor(role)) return { ok: false, error: "WRONG_LENGTH" };
  if (new Set(pin).size === 1) return { ok: false, error: "ALL_SAME" };
  if (isStraightSequence(pin)) return { ok: false, error: "SEQUENCE" };
  return { ok: true };
}

/** Hash a PIN for storage. Never log or return the plain PIN. */
export async function hashPin(pin: string): Promise<string> {
  return bcrypt.hash(pin, PIN_BCRYPT_COST);
}

/** A real cost-12 bcrypt hash of a random value, used so "no such user" costs the same as a wrong PIN. */
const DUMMY_HASH = "$2b$12$RyNCGpfWDvKtx19ccWZ2aun2BMpjeIXlCiqC1i1KC3c.nY.onntOy";

export async function verifyPinHash(pin: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pin, hash);
}

/** Burn the same time as a real PIN check. The result is ignored. */
export async function dummyCompare(pin: string): Promise<void> {
  await bcrypt.compare(pin, DUMMY_HASH);
}

export const LOCKOUT = {
  maxAttempts: 5,
  lockMinutes: 15,
  /** A wrong PIN counts as attempt 1 when the previous wrong PIN is older than this. */
  decayHours: 24,
} as const;

export type WrongPinResult =
  | { status: "counted"; attempts: number }
  | { status: "locked_now"; lockedUntil: Date }
  | { status: "already_locked" };

/**
 * Count one wrong PIN, in ONE statement. Postgres locks the row and re-checks the WHERE after any
 * wait, so parallel wrong PINs cannot push the count past the limit: once the 5th locks the user,
 * the rest match no row (already_locked) and are not counted.
 */
export async function registerWrongPin(client: DbClient, userId: string): Promise<WrongPinResult> {
  const { maxAttempts, lockMinutes, decayHours } = LOCKOUT;
  const rows = await client.$queryRaw<{ pinAttempts: number; pinLockedUntil: Date | null; locked: boolean }[]>`
    UPDATE "User" SET
      "pinAttempts" = CASE
        WHEN (CASE WHEN "pinLastFailedAt" IS NULL OR "pinLastFailedAt" < now() - make_interval(hours => ${decayHours}::int)
                   THEN 1 ELSE "pinAttempts" + 1 END) >= ${maxAttempts}::int
        THEN 0
        ELSE (CASE WHEN "pinLastFailedAt" IS NULL OR "pinLastFailedAt" < now() - make_interval(hours => ${decayHours}::int)
                   THEN 1 ELSE "pinAttempts" + 1 END)
      END,
      "pinLockedUntil" = CASE
        WHEN (CASE WHEN "pinLastFailedAt" IS NULL OR "pinLastFailedAt" < now() - make_interval(hours => ${decayHours}::int)
                   THEN 1 ELSE "pinAttempts" + 1 END) >= ${maxAttempts}::int
        THEN now() + make_interval(mins => ${lockMinutes}::int)
        ELSE "pinLockedUntil"
      END,
      "pinLastFailedAt" = now()
    WHERE id = ${userId}
      AND ("pinLockedUntil" IS NULL OR "pinLockedUntil" <= now())
    RETURNING "pinAttempts", "pinLockedUntil", ("pinLockedUntil" > now()) AS locked`;

  if (rows.length === 0) return { status: "already_locked" };
  const row = rows[0];
  if (row.locked && row.pinLockedUntil) return { status: "locked_now", lockedUntil: row.pinLockedUntil };
  return { status: "counted", attempts: Number(row.pinAttempts) };
}

/**
 * A correct PIN resets the counters, but only if the user is not locked right now.
 * This closes the race where a parallel request locked the user after our own lock check.
 */
export async function registerCorrectPin(client: DbClient, userId: string): Promise<"ok" | "locked"> {
  const rows = await client.$queryRaw<{ id: string }[]>`
    UPDATE "User"
    SET "pinAttempts" = 0, "pinLockedUntil" = NULL, "pinLastFailedAt" = NULL
    WHERE id = ${userId}
      AND ("pinLockedUntil" IS NULL OR "pinLockedUntil" <= now())
    RETURNING id`;
  return rows.length > 0 ? "ok" : "locked";
}

/** Manager or Owner unlocks a user early. MANAGER may unlock STAFF only. No UI until Sprint 4. */
export async function unlockUser(client: DbClient, actor: AuthActor, targetUserId: string): Promise<void> {
  const target = await client.user.findFirst({
    where: { id: targetUserId, storeId: actor.storeId },
    select: { id: true, role: true, pinAttempts: true, pinLockedUntil: true },
  });
  if (!target) throw new ForbiddenError("User not found.");
  if (!canManage(actor.role, target.role)) throw new ForbiddenError("You cannot manage this user.");

  await client.user.update({
    where: { id: target.id },
    data: { pinAttempts: 0, pinLockedUntil: null, pinLastFailedAt: null },
  });
  await writeAudit(client, {
    storeId: actor.storeId,
    userId: actor.id,
    action: "user.unlock",
    entityType: "User",
    entityId: target.id,
    before: { pinAttempts: target.pinAttempts, pinLockedUntil: target.pinLockedUntil?.toISOString() ?? null },
    after: { pinAttempts: 0, pinLockedUntil: null },
  });
}
