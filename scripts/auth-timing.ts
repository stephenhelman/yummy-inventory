// Informational: compares login time for an unknown user vs a wrong PIN (dev database only).
//   npx tsx scripts/auth-timing.ts
// bcrypt dominates both paths, so the medians should be close. Not a pass/fail check.
import { assertNotProd } from "./check-env";

const RUNS = 12;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

(async () => {
  await assertNotProd(process.argv);
  const { db } = await import("../src/lib/db");
  const { hashPin } = await import("../src/lib/auth/pin");
  const { attemptLogin, getStoreId } = await import("../src/lib/auth/login");
  const { hashDeviceId, newDeviceId } = await import("../src/lib/auth/device");

  const storeId = await getStoreId();
  const user = await db.user.create({
    data: { storeId, name: `zz-test-timing-${Date.now()}`, role: "STAFF", pinHash: await hashPin("7295") },
  });
  const device = hashDeviceId(newDeviceId());
  const unknown: number[] = [];
  const wrong: number[] = [];
  try {
    await attemptLogin({ userId: "no-such-user", pin: "1357", deviceIdHash: device, installed: true }); // warm up
    for (let i = 0; i < RUNS; i++) {
      let t = performance.now();
      await attemptLogin({ userId: "no-such-user", pin: "1357", deviceIdHash: device, installed: true });
      unknown.push(performance.now() - t);

      await db.user.update({ where: { id: user.id }, data: { pinAttempts: 0, pinLockedUntil: null, pinLastFailedAt: null } });
      t = performance.now();
      await attemptLogin({ userId: user.id, pin: "1357", deviceIdHash: device, installed: true });
      wrong.push(performance.now() - t);
    }
    const u = median(unknown);
    const w = median(wrong);
    console.log(`median over ${RUNS} runs: unknown user ${u.toFixed(0)} ms, wrong PIN ${w.toFixed(0)} ms, difference ${(Math.abs(u - w)).toFixed(0)} ms (${((Math.abs(u - w) / Math.max(u, w)) * 100).toFixed(0)}%)`);
  } finally {
    await db.authAttempt.deleteMany({ where: { OR: [{ userId: user.id }, { deviceIdHash: device }] } });
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
})();
