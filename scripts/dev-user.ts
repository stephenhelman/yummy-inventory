// Dev-only helper for testing on real phones (docs/ENVIRONMENTS.md).
//
//   npm run dev:user -- --name "Test Staff" --role STAFF --pin 4821 [--locale es]
//   npm run dev:user -- --reset-device "Test Staff"
//
// Guards: prod guard, refuses VERCEL_ENV=production, never accepts --prod-confirm.
// The PIN is validated with the same rules as the app and is never printed.
// A PIN typed on the command line lands in your shell history: use a throwaway value.
import { ProdGuardError, assertNotProd } from "./check-env";
import { isRole, type AuthActor } from "../src/lib/auth/roles";
import { validatePinFormat } from "../src/lib/auth/pin-rules";

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--prod-confirm")) throw new Error("dev:user is dev-only. --prod-confirm is not accepted.");
  if (process.env.VERCEL_ENV === "production") throw new Error("Refusing to run: VERCEL_ENV=production.");

  await assertNotProd(["node", "dev-user"]);

  // Load the database only after the guard has passed.
  const { db } = await import("../src/lib/db");
  try {
    const store = await db.store.findFirstOrThrow({ select: { id: true } });
    const resetName = flag(argv, "--reset-device");

    if (argv.includes("--reset-device")) {
      if (!resetName) throw new Error('Usage: --reset-device "<name>"');
      const target = await db.user.findFirst({
        where: { storeId: store.id, name: { equals: resetName, mode: "insensitive" } },
        select: { id: true, name: true, role: true },
      });
      if (!target) throw new Error(`No user named "${resetName}".`);
      const owner = await db.user.findFirst({
        where: { storeId: store.id, role: "OWNER", active: true },
        select: { id: true, storeId: true, role: true },
        orderBy: { createdAt: "asc" },
      });
      if (!owner) throw new Error("No active OWNER to act as. Run db:seed first.");
      const actor: AuthActor = { id: owner.id, storeId: owner.storeId, role: owner.role };
      const { resetUserDevices } = await import("../src/lib/auth/device");
      const result = await resetUserDevices(db, actor, target.id);
      console.log(
        `Reset ${target.name} (${target.role}): ${result.devicesRevoked} device(s) and ${result.sessionsRevoked} session(s) revoked.`,
      );
      return;
    }

    const name = flag(argv, "--name")?.trim();
    const role = flag(argv, "--role")?.toUpperCase();
    const pin = flag(argv, "--pin");
    const locale = flag(argv, "--locale") ?? "en";
    if (!name || !role || !pin) {
      throw new Error('Usage: --name "Test Staff" --role STAFF|MANAGER|OWNER --pin <digits> [--locale en|es]');
    }
    if (!isRole(role)) throw new Error(`Unknown role "${role}". Use STAFF, MANAGER or OWNER.`);
    if (locale !== "en" && locale !== "es") throw new Error('--locale must be "en" or "es".');

    const check = validatePinFormat(pin, role);
    if (!check.ok) throw new Error(`Invalid PIN for ${role} (${check.error}). Nothing was created.`);

    const taken = await db.user.findFirst({
      where: { storeId: store.id, name: { equals: name, mode: "insensitive" } },
      select: { id: true },
    });
    if (taken) throw new Error(`A user named "${name}" already exists (id ${taken.id}).`);

    const { hashPin } = await import("../src/lib/auth/pin");
    const user = await db.user.create({
      data: { storeId: store.id, name, role, pinHash: await hashPin(pin), locale, active: true },
      select: { id: true },
    });
    console.log(`Created ${role} "${name}" (locale ${locale}). id: ${user.id}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof ProdGuardError || err instanceof Error ? err.message : err);
  process.exit(1);
});
