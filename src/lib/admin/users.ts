import type { Role } from "@/generated/prisma/client";
import { writeAudit, type DbClient } from "@/lib/auth/audit";
import { resetUserDevices } from "@/lib/auth/device";
import { hashPin, registerCorrectPin, registerWrongPin, unlockUser, verifyPinHash } from "@/lib/auth/pin";
import { ForbiddenError, canManage } from "@/lib/auth/roles";
import { revokeUserSessions } from "@/lib/auth/session";
import { ActionError, assertUpdated, parseVersion, type AdminContext } from "./core";
import type { Issue } from "./product-rules";
import { parseUserInput, pinFormatIssues, pinLengthChanges, type UserFormState } from "./user-rules";

// Users: list, add, edit (name, role, language, active), set a PIN, unlock, reset phones, and "Change my PIN".
//
// Who may do what (docs/SPRINT_PLAN.md section 4, Roles):
//   OWNER   manages anyone, and is the only one who changes roles.
//   MANAGER manages STAFF only (canManage).
//   STAFF   manages nobody, but changes their own PIN.
// Nobody may deactivate themselves, change their own role, or switch off the last active Owner.
// The PIN, plain or hashed, is never written to the audit log.

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function lockStore(tx: { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> }, storeId: string) {
  await tx.$queryRaw`SELECT id FROM "Store" WHERE id = ${storeId} FOR UPDATE`;
}

const userSnapshot = (u: { name: string; role: Role; locale: string; active: boolean }) => ({
  name: u.name,
  role: u.role,
  locale: u.locale,
  active: u.active,
});

// ---------- reading ----------

export interface UserListItem {
  id: string;
  name: string;
  role: Role;
  active: boolean;
  locked: boolean;
  lockedMinutes: number;
  phones: number;
  lastSignIn: Date | null;
}

export async function loadUserList(client: DbClient, storeId: string, now: Date = new Date()): Promise<UserListItem[]> {
  const rows = await client.user.findMany({
    where: { storeId },
    select: {
      id: true,
      name: true,
      role: true,
      active: true,
      pinLockedUntil: true,
      devices: { where: { revokedAt: null }, select: { id: true } },
      sessions: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
    },
  });
  const order: Record<Role, number> = { OWNER: 0, MANAGER: 1, STAFF: 2 };
  return rows
    .map((r) => {
      const locked = r.pinLockedUntil !== null && r.pinLockedUntil.getTime() > now.getTime();
      return {
        id: r.id,
        name: r.name,
        role: r.role,
        active: r.active,
        locked,
        lockedMinutes: locked && r.pinLockedUntil ? Math.ceil((r.pinLockedUntil.getTime() - now.getTime()) / 60_000) : 0,
        phones: r.devices.length,
        lastSignIn: r.sessions[0]?.createdAt ?? null,
      };
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || order[a.role] - order[b.role] || a.name.localeCompare(b.name));
}

export interface UserDetail {
  id: string;
  name: string;
  role: Role;
  locale: string;
  active: boolean;
  updatedAt: Date;
  locked: boolean;
  lockedMinutes: number;
  devices: { id: string; label: string | null; boundAt: Date; lastSeenAt: Date }[];
  lastSignIn: Date | null;
}

export async function loadUserDetail(client: DbClient, storeId: string, userId: string, now: Date = new Date()): Promise<UserDetail | null> {
  const r = await client.user.findFirst({
    where: { id: userId, storeId },
    select: {
      id: true,
      name: true,
      role: true,
      locale: true,
      active: true,
      updatedAt: true,
      pinLockedUntil: true,
      devices: { where: { revokedAt: null }, orderBy: { boundAt: "asc" }, select: { id: true, label: true, boundAt: true, lastSeenAt: true } },
      sessions: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
    },
  });
  if (!r) return null;
  const locked = r.pinLockedUntil !== null && r.pinLockedUntil.getTime() > now.getTime();
  return {
    id: r.id,
    name: r.name,
    role: r.role,
    locale: r.locale,
    active: r.active,
    updatedAt: r.updatedAt,
    locked,
    lockedMinutes: locked && r.pinLockedUntil ? Math.ceil((r.pinLockedUntil.getTime() - now.getTime()) / 60_000) : 0,
    devices: r.devices,
    lastSignIn: r.sessions[0]?.createdAt ?? null,
  };
}

export function userToForm(u: Pick<UserDetail, "name" | "role" | "locale" | "active">): UserFormState {
  return { name: u.name, role: u.role, locale: u.locale, active: u.active, pin: "" };
}

// ---------- add ----------

export async function createUserRecord(ctx: AdminContext, args: { form: unknown }): Promise<{ id: string; version: string }> {
  const { actor } = ctx;
  const parsed = parseUserInput(args.form);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const input = parsed.value;
  if (!canManage(actor.role, input.role)) throw new ForbiddenError("You cannot add this kind of user.");

  const issues: Issue[] = input.pin === null ? [{ field: "pin", code: "PIN_WRONG_LENGTH" }] : pinFormatIssues(input.pin, input.role, "pin");
  if (issues.length > 0 || input.pin === null) throw new ActionError("INVALID", undefined, issues);
  const pinHash = await hashPin(input.pin); // slow on purpose: before the transaction, not inside it

  return ctx.db.$transaction(async (tx) => {
    await lockStore(tx, actor.storeId);
    const names = await tx.user.findMany({ where: { storeId: actor.storeId }, select: { name: true } });
    if (names.some((u) => sameName(u.name, input.name))) throw new ActionError("INVALID", undefined, [{ field: "name", code: "NAME_TAKEN" }]);
    const created = await tx.user.create({
      data: { storeId: actor.storeId, name: input.name, role: input.role, locale: input.locale, pinHash, active: input.active },
    });
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: "user.create",
      entityType: "User",
      entityId: created.id,
      after: userSnapshot(created),
    });
    return { id: created.id, version: created.updatedAt.toISOString() };
  });
}

// ---------- edit ----------

export async function updateUserRecord(
  ctx: AdminContext,
  args: { userId: unknown; version: unknown; form: unknown },
): Promise<{ version: string; changed: boolean }> {
  const { actor } = ctx;
  if (typeof args.userId !== "string" || args.userId === "") throw new ActionError("NOT_FOUND");
  const userId = args.userId;
  const version = parseVersion(args.version);
  const parsed = parseUserInput(args.form);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const input = parsed.value;
  const pinHash = input.pin !== null ? await hashPin(input.pin) : null;

  return ctx.db.$transaction(async (tx) => {
    await lockStore(tx, actor.storeId);
    const target = await tx.user.findFirst({ where: { id: userId, storeId: actor.storeId } });
    if (!target) throw new ActionError("NOT_FOUND");
    const isSelf = target.id === actor.id;
    if (!isSelf && !canManage(actor.role, target.role)) throw new ForbiddenError("You cannot manage this user.");
    if (target.updatedAt.getTime() !== version.getTime()) throw new ActionError("CONFLICT", "This was changed by someone else.");

    const roleChanged = input.role !== target.role;
    const deactivating = target.active && !input.active;
    const issues: Issue[] = [];

    if (roleChanged && actor.role !== "OWNER") issues.push({ field: "role", code: "ROLE_NOT_ALLOWED" });
    if (isSelf && roleChanged) issues.push({ field: "role", code: "SELF_PROTECTED" });
    if (isSelf && deactivating) issues.push({ field: "active", code: "SELF_PROTECTED" });
    if (!sameName(target.name, input.name)) {
      const others = await tx.user.findMany({ where: { storeId: actor.storeId, id: { not: target.id } }, select: { name: true } });
      if (others.some((u) => sameName(u.name, input.name))) issues.push({ field: "name", code: "NAME_TAKEN" });
    }
    if (target.role === "OWNER" && target.active && (roleChanged || deactivating)) {
      const otherOwners = await tx.user.count({ where: { storeId: actor.storeId, role: "OWNER", active: true, id: { not: target.id } } });
      if (otherOwners === 0) issues.push({ field: roleChanged ? "role" : "active", code: "LAST_OWNER" });
    }
    // A STAFF PIN has 4 digits and a MANAGER/OWNER PIN has 6, so a move across that line needs a new PIN.
    let newPinHash: string | null = null;
    if (roleChanged && pinLengthChanges(target.role, input.role)) {
      if (input.pin === null) issues.push({ field: "pin", code: "ROLE_CHANGE_NEEDS_PIN" });
      else {
        const bad = pinFormatIssues(input.pin, input.role, "pin");
        if (bad.length > 0) issues.push(...bad);
        else newPinHash = pinHash;
      }
    }
    if (issues.length > 0) throw new ActionError("INVALID", undefined, issues);

    const before = userSnapshot(target);
    const after = userSnapshot({ ...target, name: input.name, role: input.role, locale: input.locale, active: input.active });
    if (JSON.stringify(before) === JSON.stringify(after)) return { version: target.updatedAt.toISOString(), changed: false };

    assertUpdated(
      await tx.user.updateMany({
        where: { id: target.id, storeId: actor.storeId, updatedAt: version },
        data: {
          name: input.name,
          role: input.role,
          locale: input.locale,
          active: input.active,
          deactivatedAt: !input.active ? (target.active ? ctx.now : target.deactivatedAt) : null,
          ...(newPinHash ? { pinHash: newPinHash, pinAttempts: 0, pinLockedUntil: null, pinLastFailedAt: null } : {}),
        },
      }),
    );
    // A new role means a new device limit and PIN rules; a deactivated person is signed out everywhere, now.
    if (roleChanged) {
      await tx.device.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: ctx.now } });
      await revokeUserSessions(tx, target.id, undefined, ctx.now);
    } else if (deactivating) {
      await revokeUserSessions(tx, target.id, undefined, ctx.now);
    }
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: roleChanged ? "user.role.change" : deactivating ? "user.deactivate" : !target.active && input.active ? "user.reactivate" : "user.update",
      entityType: "User",
      entityId: target.id,
      before,
      after,
    });
    const fresh = await tx.user.findUniqueOrThrow({ where: { id: target.id }, select: { updatedAt: true } });
    return { version: fresh.updatedAt.toISOString(), changed: true };
  });
}

// ---------- PIN, unlock, phones ----------

/** A manager or owner sets someone else's PIN (a forgotten one). Their sessions end; their phones stay bound. */
export async function setUserPinRecord(ctx: AdminContext, args: { userId: unknown; pin: unknown }): Promise<{ sessionsRevoked: number }> {
  const { actor } = ctx;
  if (typeof args.userId !== "string" || args.userId === "") throw new ActionError("NOT_FOUND");
  const userId = args.userId;
  if (userId === actor.id) throw new ActionError("INVALID", undefined, [{ field: "pin", code: "SELF_PROTECTED" }]);
  const target = await ctx.db.user.findFirst({ where: { id: userId, storeId: actor.storeId }, select: { id: true, role: true } });
  if (!target) throw new ActionError("NOT_FOUND");
  if (!canManage(actor.role, target.role)) throw new ForbiddenError("You cannot manage this user.");
  const pin = typeof args.pin === "string" ? args.pin : "";
  const issues = pinFormatIssues(pin, target.role, "pin");
  if (issues.length > 0) throw new ActionError("INVALID", undefined, issues);
  const pinHash = await hashPin(pin);

  return ctx.db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: target.id }, data: { pinHash, pinAttempts: 0, pinLockedUntil: null, pinLastFailedAt: null } });
    const sessionsRevoked = await revokeUserSessions(tx, target.id, undefined, ctx.now);
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: "user.pin.set",
      entityType: "User",
      entityId: target.id,
      after: { sessionsRevoked },
    });
    return { sessionsRevoked };
  });
}

export async function unlockUserRecord(ctx: AdminContext, args: { userId: unknown }): Promise<{ ok: true }> {
  if (typeof args.userId !== "string" || args.userId === "") throw new ActionError("NOT_FOUND");
  await unlockUser(ctx.db, ctx.actor, args.userId);
  return { ok: true };
}

export async function resetPhonesRecord(
  ctx: AdminContext,
  args: { userId: unknown },
): Promise<{ devicesRevoked: number; sessionsRevoked: number }> {
  if (typeof args.userId !== "string" || args.userId === "") throw new ActionError("NOT_FOUND");
  // Resetting your own phones would sign you out of the screen you are using. Use Sign out instead.
  if (args.userId === ctx.actor.id) throw new ActionError("INVALID", undefined, [{ field: "pin", code: "SELF_PROTECTED" }]);
  return resetUserDevices(ctx.db, ctx.actor, args.userId, ctx.now);
}

/**
 * "Change my PIN" for everyone. The current PIN is checked first, and a wrong one counts toward the same
 * lockout as the login screen, so this cannot be used to guess a PIN from inside a stolen session. Other
 * sessions are signed out (this one stays).
 */
export async function changeMyPinRecord(
  ctx: AdminContext,
  args: { currentPin: unknown; newPin: unknown; confirmPin: unknown },
): Promise<{ sessionsRevoked: number }> {
  const { actor, user } = ctx;
  const current = typeof args.currentPin === "string" ? args.currentPin : "";
  const next = typeof args.newPin === "string" ? args.newPin : "";
  const confirm = typeof args.confirmPin === "string" ? args.confirmPin : "";

  // Format problems never touch the lockout counter.
  const issues: Issue[] = [...pinFormatIssues(next, actor.role, "newPin")];
  if (next !== confirm) issues.push({ field: "confirmPin", code: "PIN_MISMATCH" });
  if (current !== "" && next === current) issues.push({ field: "newPin", code: "PIN_SAME_AS_OLD" });
  if (current === "") issues.push({ field: "currentPin", code: "CURRENT_PIN_WRONG" });
  if (issues.length > 0) throw new ActionError("INVALID", undefined, issues);

  const row = await ctx.db.user.findFirst({ where: { id: actor.id, storeId: actor.storeId, active: true }, select: { pinHash: true, pinLockedUntil: true } });
  if (!row) throw new ActionError("NOT_FOUND");
  if (row.pinLockedUntil && row.pinLockedUntil.getTime() > ctx.now.getTime()) {
    throw new ActionError("INVALID", undefined, [{ field: "currentPin", code: "ACCOUNT_LOCKED" }]);
  }
  if (!(await verifyPinHash(current, row.pinHash))) {
    const r = await registerWrongPin(ctx.db, actor.id);
    throw new ActionError("INVALID", undefined, [{ field: "currentPin", code: r.status === "counted" ? "CURRENT_PIN_WRONG" : "ACCOUNT_LOCKED" }]);
  }
  if ((await registerCorrectPin(ctx.db, actor.id)) === "locked") {
    throw new ActionError("INVALID", undefined, [{ field: "currentPin", code: "ACCOUNT_LOCKED" }]);
  }
  const pinHash = await hashPin(next);

  return ctx.db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: actor.id }, data: { pinHash } });
    const sessionsRevoked = await revokeUserSessions(tx, actor.id, user.sessionId, ctx.now);
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: "user.pin.change",
      entityType: "User",
      entityId: actor.id,
      after: { sessionsRevoked },
    });
    return { sessionsRevoked };
  });
}
