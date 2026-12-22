import type { Role } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { logAuthAttempt } from "./audit";
import { attemptGeo, authReasonForFence, checkFence, geoCheckData } from "./geo";
import { bindDevice, deviceLabel } from "./device";
import { browserStaffLoginAllowed } from "./env";
import { LOCKOUT, dummyCompare, pinLengthFor, registerCorrectPin, registerWrongPin, verifyPinHash } from "./pin";
import { createSession } from "./session";
import type { FenceDetail } from "@/lib/geo/fence";

// The login orchestrator. It never touches cookies: the server action sets them from the
// result, so scripts can call this directly.
//
// Order (docs/SPRINT_PLAN.md section 4): load user -> lock check -> verify PIN (wrong PIN is
// counted atomically) -> installed check -> geofence (STAFF) -> lock the user row -> bind device ->
// create session (+ GeoCheck). A device, installed-app or fence rejection after a correct PIN is NOT
// a failed attempt.

export interface LoginInput {
  userId: string;
  pin: string;
  deviceIdHash: string;
  /** Reported by the browser; the server cannot verify it. */
  installed: boolean;
  /** The browser's location reading (untrusted; parsed and judged by the server). Required for STAFF in practice. */
  geo?: unknown;
  userAgent?: string | null;
  now?: Date;
}

export type LoginFailure =
  | { ok: false; code: "INVALID_CREDENTIALS" } // unknown/inactive user, bad format, wrong PIN
  | { ok: false; code: "WRONG_PIN"; attemptsLeft: number }
  | { ok: false; code: "LOCKED"; lockedUntil: Date | null }
  | { ok: false; code: "DEVICE_LIMIT" }
  | { ok: false; code: "NOT_INSTALLED" }
  // STAFF outside the fence, or location denied/unavailable. `detail` lets the app say why (e.g. POOR_ACCURACY).
  | { ok: false; code: "GEO_BLOCKED"; reason: "OUTSIDE" | "DENIED" | "UNAVAILABLE"; detail: FenceDetail | null };

export type LoginResult =
  | {
      ok: true;
      token: string;
      expiresAt: Date;
      newlyBound: boolean;
      user: { id: string; name: string; role: Role; locale: string };
    }
  | LoginFailure;

let storeIdPromise: Promise<string> | null = null;

/** The store id (one store). Cached per server instance. */
export function getStoreId(): Promise<string> {
  storeIdPromise ??= db.store.findFirstOrThrow({ select: { id: true } }).then((s) => s.id);
  return storeIdPromise;
}

export async function attemptLogin(input: LoginInput): Promise<LoginResult> {
  const now = input.now ?? new Date();
  const storeId = await getStoreId();
  const common = { storeId, userId: input.userId, deviceIdHash: input.deviceIdHash };

  const user = await db.user.findUnique({
    where: { id: input.userId },
    select: { id: true, storeId: true, name: true, role: true, locale: true, active: true, pinHash: true, pinLockedUntil: true },
  });

  // Unknown or inactive user: same cost as a wrong PIN (one bcrypt, one UPDATE round trip that
  // matches no row, one insert), same generic answer.
  if (!user || user.storeId !== storeId || !user.active) {
    await dummyCompare(input.pin);
    await registerWrongPin(db, "");
    await logAuthAttempt(db, { ...common, userId: user ? user.id : null, success: false, reason: user ? "INACTIVE_USER" : "UNKNOWN_USER" });
    return { ok: false, code: "INVALID_CREDENTIALS" };
  }

  // Malformed PIN (wrong length or not digits): treated like a wrong guess for timing, but not counted.
  if (!/^\d+$/.test(input.pin) || input.pin.length !== pinLengthFor(user.role)) {
    await dummyCompare(input.pin);
    await registerWrongPin(db, "");
    await logAuthAttempt(db, { ...common, success: false, reason: "BAD_FORMAT" });
    return { ok: false, code: "INVALID_CREDENTIALS" };
  }

  // Locked: do not check the PIN (that would let a guesser confirm a guess during the lock).
  if (user.pinLockedUntil && user.pinLockedUntil.getTime() > now.getTime()) {
    await logAuthAttempt(db, { ...common, success: false, reason: "LOCKED" });
    return { ok: false, code: "LOCKED", lockedUntil: user.pinLockedUntil };
  }

  const pinOk = await verifyPinHash(input.pin, user.pinHash);

  if (!pinOk) {
    const result = await registerWrongPin(db, user.id);
    if (result.status === "already_locked") {
      // A parallel request locked the user between our read and this update. Not counted.
      const fresh = await db.user.findUnique({ where: { id: user.id }, select: { pinLockedUntil: true } });
      await logAuthAttempt(db, { ...common, success: false, reason: "LOCKED" });
      return { ok: false, code: "LOCKED", lockedUntil: fresh?.pinLockedUntil ?? null };
    }
    if (result.status === "locked_now") {
      await logAuthAttempt(db, { ...common, success: false, reason: "LOCKED_NOW" });
      return { ok: false, code: "LOCKED", lockedUntil: result.lockedUntil };
    }
    await logAuthAttempt(db, { ...common, success: false, reason: "WRONG_PIN" });
    return { ok: false, code: "WRONG_PIN", attemptsLeft: Math.max(LOCKOUT.maxAttempts - result.attempts, 0) };
  }

  // Correct PIN. Reset the counters unless a parallel request just locked this user.
  if ((await registerCorrectPin(db, user.id)) === "locked") {
    await logAuthAttempt(db, { ...common, success: false, reason: "LOCKED" });
    const fresh = await db.user.findUnique({ where: { id: user.id }, select: { pinLockedUntil: true } });
    return { ok: false, code: "LOCKED", lockedUntil: fresh?.pinLockedUntil ?? null };
  }

  // STAFF must use the installed app (unless the dev/Preview flag is on). Not a failed attempt.
  if (user.role === "STAFF" && !input.installed && !browserStaffLoginAllowed()) {
    await logAuthAttempt(db, { ...common, success: false, reason: "NOT_INSTALLED" });
    return { ok: false, code: "NOT_INSTALLED" };
  }

  // Geofence. STAFF must be inside; MANAGER and OWNER are exempt (their location is still recorded).
  const fence = await checkFence(db, { role: user.role, rawInput: input.geo, storeId, now });
  if (!fence.allowed) {
    await logAuthAttempt(db, { ...common, success: false, reason: authReasonForFence(fence), geo: attemptGeo(fence) });
    return { ok: false, code: "GEO_BLOCKED", reason: fence.reason === "OUTSIDE" || fence.reason === "DENIED" ? fence.reason : "UNAVAILABLE", detail: fence.detail };
  }

  const outcome = await db.$transaction(async (tx) => {
    // Serialize logins for this user so two simultaneous first logins cannot both bind.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
    const locked = await tx.user.findUnique({ where: { id: user.id }, select: { role: true, locale: true, active: true } });
    if (!locked || !locked.active) {
      await logAuthAttempt(tx, { ...common, success: false, reason: "INACTIVE_USER" });
      return { kind: "invalid" as const };
    }

    const bound = await bindDevice(
      tx,
      { id: user.id, role: locked.role },
      input.deviceIdHash,
      deviceLabel(input.userAgent, input.installed),
      now,
    );
    if (!bound.ok) {
      await logAuthAttempt(tx, { ...common, success: false, reason: "DEVICE_LIMIT" });
      return { kind: "device_limit" as const };
    }

    const session = await createSession(tx, { userId: user.id, deviceId: bound.deviceId, role: locked.role, now });
    await tx.geoCheck.create({ data: geoCheckData(fence, { userId: user.id, sessionId: session.sessionId }) });
    await logAuthAttempt(tx, { ...common, success: true, reason: "SUCCESS", geo: attemptGeo(fence) });
    return { kind: "ok" as const, session, newlyBound: bound.newlyBound, role: locked.role, locale: locked.locale };
  });

  if (outcome.kind === "invalid") return { ok: false, code: "INVALID_CREDENTIALS" };
  if (outcome.kind === "device_limit") return { ok: false, code: "DEVICE_LIMIT" };
  return {
    ok: true,
    token: outcome.session.token,
    expiresAt: outcome.session.expiresAt,
    newlyBound: outcome.newlyBound,
    user: { id: user.id, name: user.name, role: outcome.role, locale: outcome.locale },
  };
}

export interface LoginUser {
  id: string;
  name: string;
  role: Role;
}

/**
 * Names shown on the login grid. Sprint 2: every active user. Sprint 3 passes the geofence
 * result so staff are hidden off-site; the grid itself does not change.
 */
export async function listLoginUsers(options: { includeStaff?: boolean } = {}): Promise<LoginUser[]> {
  const includeStaff = options.includeStaff ?? true;
  const users = await db.user.findMany({
    where: { active: true, ...(includeStaff ? {} : { role: { not: "STAFF" } }) },
    select: { id: true, name: true, role: true },
  });
  const order: Record<Role, number> = { OWNER: 0, MANAGER: 1, STAFF: 2 };
  return users.sort((a, b) => order[a.role] - order[b.role] || a.name.localeCompare(b.name));
}

/**
 * The login screen's location check, before any staff name is shown. The browser sends its reading;
 * the server judges it as STAFF would be judged. Staff names come back ONLY when the answer is OK, so
 * they never appear in the page HTML. Writes nothing (an unauthenticated write on every page load
 * would let anyone fill the database). Never returns the distance, the radius or the store location.
 */
export async function locateForLoginGrid(rawInput: unknown): Promise<{
  reason: "OK" | "OUTSIDE" | "DENIED" | "UNAVAILABLE";
  detail: FenceDetail | null;
  staff: LoginUser[];
}> {
  const fence = await checkFence(db, { role: "STAFF", rawInput });
  if (!fence.allowed) {
    return { reason: fence.reason === "OK" || fence.reason === "EXEMPT" ? "UNAVAILABLE" : fence.reason, detail: fence.detail, staff: [] };
  }
  const everyone = await listLoginUsers();
  return { reason: "OK", detail: null, staff: everyone.filter((u) => u.role === "STAFF") };
}
