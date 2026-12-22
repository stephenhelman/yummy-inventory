// Auth core checks against the DEV database (docs/SPRINT_PLAN.md Sprint 2).
//   npm run check:auth
// Creates throwaway users named "zz-test-*", exercises src/lib/auth directly, then removes
// everything it created. AuditLog rows cannot be deleted (append-only trigger), so a few
// "user.unlock" / "device.reset" rows stay on dev until the next `migrate reset`.
import { formatInTimeZone } from "date-fns-tz";
import { assertNotProd } from "./check-env";

type Check = { name: string; fn: () => Promise<void> | void };
const checks: Check[] = [];
const check = (name: string, fn: Check["fn"]) => checks.push({ name, fn });

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
function eq<T>(actual: T, expected: T, label: string) {
  if (actual !== expected) throw new Error(`${label}: expected ${String(expected)}, got ${String(actual)}`);
}

async function main() {
  await assertNotProd(process.argv);
  const { db } = await import("../src/lib/db");
  const { hashPin, registerCorrectPin, registerWrongPin, unlockUser, LOCKOUT } = await import("../src/lib/auth/pin");
  const { attemptLogin, getStoreId } = await import("../src/lib/auth/login");
  const { hashDeviceId, newDeviceId, resetUserDevices } = await import("../src/lib/auth/device");
  const { computeExpiry, isSessionLive, loadSessionByToken, touchSession } = await import("../src/lib/auth/session");
  const { assertAuthEnv, browserStaffLoginAllowed } = await import("../src/lib/auth/env");
  const { canManage, ForbiddenError } = await import("../src/lib/auth/roles");

  const storeId = await getStoreId();
  const owner = await db.user.findFirstOrThrow({ where: { role: "OWNER", storeId } });
  const actor = { id: owner.id, storeId, role: owner.role };

  // Audit rows can never be deleted, so any user that appears as an audit actor must live forever.
  // One inactive manager is reused for every run (created on first use).
  const managerActorUser =
    (await db.user.findFirst({ where: { storeId, name: "zz-test-actor-manager" } })) ??
    (await db.user.create({
      data: { storeId, name: "zz-test-actor-manager", role: "MANAGER", active: false, pinHash: await hashPin("482916") },
    }));
  const managerActor = { id: managerActorUser.id, storeId, role: "MANAGER" as const };

  const STAFF_PIN = "7295";
  const MGR_PIN = "482916";
  const staffHash = await hashPin(STAFF_PIN);
  const mgrHash = await hashPin(MGR_PIN);
  const created: string[] = [];
  const deviceHashes: string[] = [];
  let seq = 0;

  const newUser = async (role: "STAFF" | "MANAGER") => {
    const u = await db.user.create({
      data: { storeId, name: `zz-test-${role.toLowerCase()}-${Date.now()}-${seq++}`, role, pinHash: role === "STAFF" ? staffHash : mgrHash },
    });
    created.push(u.id);
    return u;
  };
  const newDevice = () => {
    const h = hashDeviceId(newDeviceId());
    deviceHashes.push(h);
    return h;
  };
  const pinFor = (role: string) => (role === "STAFF" ? STAFF_PIN : MGR_PIN);
  const wrongFor = (role: string) => (role === "STAFF" ? "1357" : "135790");
  const login = (userId: string, pin: string, deviceIdHash: string, installed = true) =>
    attemptLogin({ userId, pin, deviceIdHash, installed, userAgent: "check-auth" });
  const reasons = async (userId: string) => {
    const rows = await db.authAttempt.findMany({ where: { userId }, select: { reason: true } });
    const out: Record<string, number> = {};
    for (const r of rows) out[r.reason] = (out[r.reason] ?? 0) + 1;
    return out;
  };

  // ---------- pure rules ----------
  check("STAFF expiry is the next 04:00 store time, across both DST changes", () => {
    const cases: [string, string][] = [
      ["2026-03-07T20:00:00-07:00", "2026-03-08 04:00"], // evening before spring-forward
      ["2026-03-08T01:00:00-07:00", "2026-03-08 04:00"], // 1 AM: same day, 3 hours (clocks jump at 2)
      ["2026-03-08T12:00:00-06:00", "2026-03-09 04:00"],
      ["2026-10-31T23:30:00-06:00", "2026-11-01 04:00"], // before fall-back
      ["2026-11-01T12:00:00-07:00", "2026-11-02 04:00"],
      ["2026-12-22T04:00:00-07:00", "2026-12-23 04:00"], // exactly 04:00: strictly after, so tomorrow
      ["2026-12-22T10:00:00-07:00", "2026-12-23 04:00"],
    ];
    for (const [login, want] of cases) {
      const got = computeExpiry("STAFF", new Date(login));
      eq(formatInTimeZone(got, "America/Denver", "yyyy-MM-dd HH:mm"), want, `expiry for ${login}`);
      assert(got.getTime() > new Date(login).getTime(), "expiry must be after login");
      assert(got.getTime() - new Date(login).getTime() <= 25 * 3_600_000, "expiry within 25h");
    }
  });

  check("MANAGER and OWNER expiry is 12 hours", () => {
    const now = new Date("2026-12-22T15:00:00Z");
    eq(computeExpiry("MANAGER", now).toISOString(), "2026-12-23T03:00:00.000Z", "manager");
    eq(computeExpiry("OWNER", now).toISOString(), "2026-12-23T03:00:00.000Z", "owner");
  });

  check("browser STAFF login flag is impossible in production", () => {
    eq(browserStaffLoginAllowed({}), false, "unset");
    eq(browserStaffLoginAllowed({ ALLOW_BROWSER_STAFF_LOGIN: "true" }), true, "local dev");
    eq(browserStaffLoginAllowed({ ALLOW_BROWSER_STAFF_LOGIN: "true", VERCEL_ENV: "preview", NODE_ENV: "production" }), true, "preview");
    eq(browserStaffLoginAllowed({ ALLOW_BROWSER_STAFF_LOGIN: "true", VERCEL_ENV: "production", NODE_ENV: "production" }), false, "production");
    eq(browserStaffLoginAllowed({ ALLOW_BROWSER_STAFF_LOGIN: "true", NODE_ENV: "production" }), false, "non-Vercel production build");
    eq(browserStaffLoginAllowed({ ALLOW_BROWSER_STAFF_LOGIN: "yes" }), false, "only the exact string true");
    let threw = false;
    try {
      assertAuthEnv({ VERCEL_ENV: "production", ALLOW_BROWSER_STAFF_LOGIN: "true" });
    } catch {
      threw = true;
    }
    assert(threw, "assertAuthEnv must throw in production when the flag is set");
    assertAuthEnv({ VERCEL_ENV: "preview", ALLOW_BROWSER_STAFF_LOGIN: "true" });
  });

  check("canManage: MANAGER manages STAFF only, OWNER anyone", () => {
    assert(canManage("MANAGER", "STAFF"), "manager->staff");
    assert(!canManage("MANAGER", "MANAGER"), "manager->manager");
    assert(!canManage("MANAGER", "OWNER"), "manager->owner");
    assert(canManage("OWNER", "MANAGER") && canManage("OWNER", "STAFF"), "owner->all");
    assert(!canManage("STAFF", "STAFF"), "staff->staff");
  });

  // ---------- login ----------
  check("correct login creates a session and binds the device", async () => {
    const u = await newUser("STAFF");
    const d = newDevice();
    const r = await login(u.id, STAFF_PIN, d);
    assert(r.ok, "login should succeed");
    assert(r.newlyBound, "first login binds");
    const row = await loadSessionByToken(db, r.token);
    assert(row && isSessionLive(row).live, "session is live");
    const again = await login(u.id, STAFF_PIN, d);
    assert(again.ok && !again.newlyBound, "same device logs in again without a new binding");
  });

  check("STAFF cannot log in on a second device; it is not a failed attempt", async () => {
    const u = await newUser("STAFF");
    const a = newDevice();
    const b = newDevice();
    assert((await login(u.id, STAFF_PIN, a)).ok, "device A");
    const r = await login(u.id, STAFF_PIN, b);
    assert(!r.ok && r.code === "DEVICE_LIMIT", "device B refused");
    const fresh = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    eq(fresh.pinAttempts, 0, "pinAttempts");
    const r2 = await reasons(u.id);
    eq(r2.DEVICE_LIMIT, 1, "DEVICE_LIMIT rows");
    eq(r2.WRONG_PIN ?? 0, 0, "WRONG_PIN rows");
  });

  check("MANAGER: 3 devices work, the 4th is refused", async () => {
    const u = await newUser("MANAGER");
    for (let i = 0; i < 3; i++) assert((await login(u.id, MGR_PIN, newDevice(), false)).ok, `device ${i + 1}`);
    const r = await login(u.id, MGR_PIN, newDevice(), false);
    assert(!r.ok && r.code === "DEVICE_LIMIT", "4th device refused");
  });

  check("two simultaneous first logins: exactly one device binds", async () => {
    for (let round = 0; round < 3; round++) {
      const u = await newUser("STAFF");
      const [r1, r2] = await Promise.all([login(u.id, STAFF_PIN, newDevice()), login(u.id, STAFF_PIN, newDevice())]);
      const oks = [r1, r2].filter((r) => r.ok).length;
      eq(oks, 1, `round ${round}: successful logins`);
      eq(await db.device.count({ where: { userId: u.id, revokedAt: null } }), 1, `round ${round}: active devices`);
    }
  });

  check("STAFF in a normal browser is refused (not counted); allowed with the dev flag", async () => {
    const u = await newUser("STAFF");
    const d = newDevice();
    const r = await login(u.id, STAFF_PIN, d, false);
    assert(!r.ok && r.code === "NOT_INSTALLED", "refused outside the installed app");
    eq((await db.user.findUniqueOrThrow({ where: { id: u.id } })).pinAttempts, 0, "pinAttempts");
    process.env.ALLOW_BROWSER_STAFF_LOGIN = "true";
    try {
      assert((await login(u.id, STAFF_PIN, d, false)).ok, "allowed with the flag");
    } finally {
      delete process.env.ALLOW_BROWSER_STAFF_LOGIN;
    }
    // MANAGER never needs the installed app
    const m = await newUser("MANAGER");
    assert((await login(m.id, MGR_PIN, newDevice(), false)).ok, "manager in a browser");
  });

  check("unknown and inactive users get the generic error and an attempt row", async () => {
    const r = await login("does-not-exist", STAFF_PIN, newDevice());
    assert(!r.ok && r.code === "INVALID_CREDENTIALS", "unknown user");
    const u = await newUser("STAFF");
    await db.user.update({ where: { id: u.id }, data: { active: false } });
    const r2 = await login(u.id, STAFF_PIN, newDevice());
    assert(!r2.ok && r2.code === "INVALID_CREDENTIALS", "inactive user");
    eq((await reasons(u.id)).INACTIVE_USER, 1, "INACTIVE_USER rows");
    const bad = await newUser("STAFF");
    const r3 = await login(bad.id, "12", newDevice());
    assert(!r3.ok && r3.code === "INVALID_CREDENTIALS", "bad format");
    eq((await db.user.findUniqueOrThrow({ where: { id: bad.id } })).pinAttempts, 0, "bad format not counted");
  });

  // ---------- lockout ----------
  check("5 wrong PINs lock; the 6th attempt is LOCKED; a correct PIN is refused while locked", async () => {
    const u = await newUser("STAFF");
    const d = newDevice();
    for (let i = 1; i <= 4; i++) {
      const r = await login(u.id, wrongFor("STAFF"), d);
      assert(!r.ok && r.code === "WRONG_PIN", `wrong ${i}`);
    }
    const fifth = await login(u.id, wrongFor("STAFF"), d);
    assert(!fifth.ok && fifth.code === "LOCKED" && fifth.lockedUntil, "5th locks");
    const mins = (fifth.lockedUntil.getTime() - Date.now()) / 60_000;
    assert(mins > 14 && mins <= 15.1, `locked for about 15 minutes (got ${mins.toFixed(1)})`);
    const good = await login(u.id, STAFF_PIN, d);
    assert(!good.ok && good.code === "LOCKED", "correct PIN refused while locked");
    const r = await reasons(u.id);
    eq(r.WRONG_PIN, 4, "WRONG_PIN rows");
    eq(r.LOCKED_NOW, 1, "LOCKED_NOW rows");
    eq(r.LOCKED, 1, "LOCKED rows");
  });

  check("parallel wrong PINs from 0 attempts count exactly 5 and lock once", async () => {
    const u = await newUser("STAFF");
    const d = newDevice();
    await Promise.all(Array.from({ length: 12 }, () => login(u.id, wrongFor("STAFF"), d)));
    const r = await reasons(u.id);
    eq(r.WRONG_PIN ?? 0, 4, "WRONG_PIN rows");
    eq(r.LOCKED_NOW ?? 0, 1, "LOCKED_NOW rows");
    eq(r.LOCKED ?? 0, 7, "LOCKED rows");
    const fresh = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    assert(fresh.pinLockedUntil && fresh.pinLockedUntil.getTime() > Date.now(), "user is locked");
  });

  check("parallel wrong PINs from 4 attempts: exactly one triggers the lock", async () => {
    const u = await newUser("STAFF");
    await db.user.update({ where: { id: u.id }, data: { pinAttempts: 4, pinLastFailedAt: new Date() } });
    const results = await Promise.all(Array.from({ length: 12 }, () => registerWrongPin(db, u.id)));
    eq(results.filter((r) => r.status === "locked_now").length, 1, "locked_now");
    eq(results.filter((r) => r.status === "already_locked").length, 11, "already_locked");
    eq(results.filter((r) => r.status === "counted").length, 0, "counted");
  });

  check("a correct PIN cannot slip past a lock set by a parallel request", async () => {
    const u = await newUser("STAFF");
    await db.user.update({
      where: { id: u.id },
      data: { pinAttempts: 0, pinLockedUntil: new Date(Date.now() + 10 * 60_000), pinLastFailedAt: new Date() },
    });
    eq(await registerCorrectPin(db, u.id), "locked", "registerCorrectPin while locked");
    const fresh = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    assert(fresh.pinLockedUntil, "lock is still in place");
  });

  check("a lock expires after 15 minutes", async () => {
    const u = await newUser("STAFF");
    await db.user.update({ where: { id: u.id }, data: { pinAttempts: 0, pinLockedUntil: new Date(Date.now() - 1000), pinLastFailedAt: new Date() } });
    assert((await login(u.id, STAFF_PIN, newDevice())).ok, "login after the lock expired");
  });

  check("the wrong-PIN count restarts at 1 when the last failure is over 24h old", async () => {
    const u = await newUser("STAFF");
    const d = newDevice();
    for (let i = 0; i < 4; i++) await login(u.id, wrongFor("STAFF"), d);
    eq((await db.user.findUniqueOrThrow({ where: { id: u.id } })).pinAttempts, 4, "after 4 wrong");
    await db.user.update({ where: { id: u.id }, data: { pinLastFailedAt: new Date(Date.now() - 25 * 3_600_000) } });
    const r = await login(u.id, wrongFor("STAFF"), d);
    assert(!r.ok && r.code === "WRONG_PIN", "5th wrong after 25h is a plain wrong PIN");
    const fresh = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    eq(fresh.pinAttempts, 1, "pinAttempts restarted at 1");
    eq(fresh.pinLockedUntil, null, "not locked");
    // and 4 recent wrong + 1 more still locks (no decay inside 24h)
    for (let i = 0; i < 3; i++) await login(u.id, wrongFor("STAFF"), d);
    const last = await login(u.id, wrongFor("STAFF"), d);
    assert(!last.ok && last.code === "LOCKED", "5 within 24h locks");
  });

  check("a correct PIN clears pinAttempts and pinLastFailedAt", async () => {
    const u = await newUser("STAFF");
    const d = newDevice();
    await login(u.id, wrongFor("STAFF"), d);
    await login(u.id, wrongFor("STAFF"), d);
    assert((await login(u.id, STAFF_PIN, d)).ok, "login");
    const fresh = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    eq(fresh.pinAttempts, 0, "pinAttempts");
    eq(fresh.pinLastFailedAt, null, "pinLastFailedAt");
  });

  check("unlockUser: owner unlocks anyone, manager only STAFF, audit row written", async () => {
    const staff = await newUser("STAFF");
    const d = newDevice();
    await db.user.update({ where: { id: staff.id }, data: { pinLockedUntil: new Date(Date.now() + 600_000), pinAttempts: 0 } });
    const mgrActor = managerActor;
    await unlockUser(db, mgrActor, staff.id);
    assert((await login(staff.id, STAFF_PIN, d)).ok, "login after manager unlock");
    const other = await newUser("MANAGER");
    let threw = false;
    try {
      await unlockUser(db, mgrActor, other.id);
    } catch (e) {
      threw = e instanceof ForbiddenError;
    }
    assert(threw, "manager cannot unlock another manager");
    await unlockUser(db, actor, other.id); // owner can
    assert(await db.auditLog.count({ where: { action: "user.unlock", entityId: staff.id } }), "audit row");
  });

  // ---------- sessions ----------
  check("session liveness: expired, idle (manager only), deactivated, device revoked, revoked", async () => {
    const staff = await newUser("STAFF");
    const mgr = await newUser("MANAGER");
    const rs = await login(staff.id, STAFF_PIN, newDevice());
    const rm = await login(mgr.id, MGR_PIN, newDevice(), false);
    assert(rs.ok && rm.ok, "both logged in");
    const load = async (t: string) => (await loadSessionByToken(db, t))!;

    assert(isSessionLive(await load(rs.token)).live, "staff live");

    // STAFF has no idle timeout: 5 hours quiet is fine
    await db.session.updateMany({ where: { user: { id: staff.id } }, data: { lastSeenAt: new Date(Date.now() - 5 * 3_600_000) } });
    assert(isSessionLive(await load(rs.token)).live, "staff 5h idle is still live");

    // MANAGER idles out after 30 minutes
    await db.session.updateMany({ where: { userId: mgr.id }, data: { lastSeenAt: new Date(Date.now() - 31 * 60_000) } });
    const idle = isSessionLive(await load(rm.token));
    assert(!idle.live && idle.reason === "IDLE", "manager idle after 31 min");
    await db.session.updateMany({ where: { userId: mgr.id }, data: { lastSeenAt: new Date(Date.now() - 29 * 60_000) } });
    assert(isSessionLive(await load(rm.token)).live, "manager at 29 min is live");

    // absolute expiry
    await db.session.updateMany({ where: { userId: staff.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = isSessionLive(await load(rs.token));
    assert(!expired.live && expired.reason === "EXPIRED", "expired");

    // deactivated mid-session
    await db.user.update({ where: { id: mgr.id }, data: { active: false } });
    const inactive = isSessionLive(await load(rm.token));
    assert(!inactive.live && inactive.reason === "USER_INACTIVE", "deactivated user");
    await db.user.update({ where: { id: mgr.id }, data: { active: true } });

    // role change is picked up on the next read
    await db.user.update({ where: { id: mgr.id }, data: { role: "STAFF" } });
    eq((await load(rm.token)).user.role, "STAFF", "role re-read");
    await db.user.update({ where: { id: mgr.id }, data: { role: "MANAGER" } });

    // device revoked
    await db.device.updateMany({ where: { userId: mgr.id }, data: { revokedAt: new Date() } });
    const dev = isSessionLive(await load(rm.token));
    assert(!dev.live && dev.reason === "DEVICE_REVOKED", "device revoked");

    // session revoked
    await db.session.updateMany({ where: { userId: mgr.id }, data: { revokedAt: new Date() } });
    const rev = isSessionLive(await load(rm.token));
    assert(!rev.live && rev.reason === "REVOKED", "revoked");

    assert((await loadSessionByToken(db, "not-a-real-token")) === null, "unknown token");
  });

  check("touchSession is throttled to once a minute", async () => {
    const u = await newUser("MANAGER");
    const r = await login(u.id, MGR_PIN, newDevice(), false);
    assert(r.ok, "login");
    const session = (await loadSessionByToken(db, r.token))!;
    const before = session.lastSeenAt.getTime();
    await touchSession(db, session.id); // just created: within 60s, must not change
    eq((await loadSessionByToken(db, r.token))!.lastSeenAt.getTime(), before, "unchanged within 60s");
    await db.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date(Date.now() - 120_000) } });
    await touchSession(db, session.id);
    assert((await loadSessionByToken(db, r.token))!.lastSeenAt.getTime() > Date.now() - 5000, "refreshed after 2 minutes");
  });

  check("a new login revokes the older session on the same device", async () => {
    const u = await newUser("STAFF");
    const d = newDevice();
    const first = await login(u.id, STAFF_PIN, d);
    const second = await login(u.id, STAFF_PIN, d);
    assert(first.ok && second.ok, "both logins");
    const old = await loadSessionByToken(db, first.token);
    assert(old && !isSessionLive(old).live, "old session is dead");
    const fresh = await loadSessionByToken(db, second.token);
    assert(fresh && isSessionLive(fresh).live, "new session is live");
  });

  check("resetUserDevices revokes devices and sessions; the same phone can bind again", async () => {
    const u = await newUser("STAFF");
    const d = newDevice();
    const first = await login(u.id, STAFF_PIN, d);
    assert(first.ok, "login");
    const other = newDevice();
    const blocked = await login(u.id, STAFF_PIN, other);
    assert(!blocked.ok && blocked.code === "DEVICE_LIMIT", "second phone refused");
    const res = await resetUserDevices(db, actor, u.id);
    eq(res.devicesRevoked, 1, "devices revoked");
    eq(res.sessionsRevoked, 1, "sessions revoked");
    const row = await loadSessionByToken(db, first.token);
    assert(row && !isSessionLive(row).live, "old session dead");
    const rebound = await login(u.id, STAFF_PIN, other);
    assert(rebound.ok && rebound.newlyBound, "new phone binds after reset");
    const back = await login(u.id, STAFF_PIN, d); // old phone is now the second device
    assert(!back.ok && back.code === "DEVICE_LIMIT", "old phone refused after the new one bound");
    let threw = false;
    try {
      await resetUserDevices(db, managerActor, (await newUser("MANAGER")).id);
    } catch (e) {
      threw = e instanceof ForbiddenError;
    }
    assert(threw, "manager cannot reset another manager");
  });

  check("saveUserLocale updates the user and rejects unsupported locales", async () => {
    const { saveUserLocale } = await import("../src/lib/auth/locale");
    const u = await newUser("STAFF");
    eq(await saveUserLocale(db, u.id, "es"), "es", "returned locale");
    eq((await db.user.findUniqueOrThrow({ where: { id: u.id } })).locale, "es", "saved locale");
    let threw = false;
    try {
      await saveUserLocale(db, u.id, "fr");
    } catch {
      threw = true;
    }
    assert(threw, "unsupported locale rejected");
    eq((await db.user.findUniqueOrThrow({ where: { id: u.id } })).locale, "es", "unchanged after rejection");
  });

  // ---------- run ----------
  let failed = 0;
  try {
    for (const c of checks) {
      const started = Date.now();
      try {
        await c.fn();
        console.log(`PASS  ${c.name} (${Date.now() - started} ms)`);
      } catch (err) {
        failed += 1;
        console.log(`FAIL  ${c.name}\n      ${(err as Error).message}`);
      }
    }
  } finally {
    // Remove everything the run created (audit rows stay: append-only).
    await db.authAttempt.deleteMany({
      where: { OR: [{ userId: { in: created } }, { deviceIdHash: { in: deviceHashes } }] },
    });
    await db.session.deleteMany({ where: { userId: { in: created } } });
    await db.device.deleteMany({ where: { userId: { in: created } } });
    await db.user.deleteMany({ where: { id: { in: created } } });
    await db.$disconnect();
  }
  console.log(failed === 0 ? `\ncheck:auth passed (${checks.length} checks).` : `\ncheck:auth FAILED (${failed} of ${checks.length}).`);
  void LOCKOUT;
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
