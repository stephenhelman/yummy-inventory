// Dev-only: set (or show) the store's geofence until the Owner settings screen exists (Sprint 4).
//
//   npm run dev:store-geo -- --lat 31.7619 --lng -106.485 [--radius 150]
//   npm run dev:store-geo                  show the current setting
//
// Same guards as dev-user.ts: prod guard, refuses VERCEL_ENV=production, never accepts --prod-confirm.
// Calls updateStoreGeo as the Owner, so the change is audited (store.geo.update).
// Tip: to test from where you are, set the store to your own coordinates, then set the shop's later.
import { ProdGuardError, assertNotProd } from "./check-env";

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  return v !== undefined && !(v.startsWith("--")) ? v : undefined;
}

function num(raw: string | undefined, label: string): number {
  if (raw === undefined || raw.trim() === "" || !Number.isFinite(Number(raw))) {
    throw new Error(`${label} must be a number. Got ${raw === undefined ? "nothing" : `"${raw}"`}.`);
  }
  return Number(raw);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--prod-confirm")) throw new Error("dev:store-geo is dev-only. --prod-confirm is not accepted.");
  if (process.env.VERCEL_ENV === "production") throw new Error("Refusing to run: VERCEL_ENV=production.");

  await assertNotProd(["node", "dev-store-geo"]);

  const { db } = await import("../src/lib/db");
  try {
    const store = await db.store.findFirstOrThrow({
      select: { id: true, geoLat: true, geoLng: true, geoRadiusMeters: true },
    });

    if (!argv.includes("--lat") && !argv.includes("--lng") && !argv.includes("--radius")) {
      console.log(
        store.geoLat === null || store.geoLng === null
          ? `Store location is NOT set (radius ${store.geoRadiusMeters} m). STAFF are blocked until it is.`
          : `Store location: ${store.geoLat}, ${store.geoLng} (radius ${store.geoRadiusMeters} m).`,
      );
      return;
    }

    const lat = num(flag(argv, "--lat"), "--lat");
    const lng = num(flag(argv, "--lng"), "--lng");
    const radiusMeters = argv.includes("--radius") ? num(flag(argv, "--radius"), "--radius") : store.geoRadiusMeters;

    const owner = await db.user.findFirst({
      where: { storeId: store.id, role: "OWNER", active: true },
      select: { id: true, storeId: true, role: true },
      orderBy: { createdAt: "asc" },
    });
    if (!owner) throw new Error("No active OWNER to act as. Run db:seed first.");

    const { updateStoreGeo } = await import("../src/lib/auth/geo");
    const result = await updateStoreGeo(db, { id: owner.id, storeId: owner.storeId, role: owner.role }, { lat, lng, radiusMeters });
    console.log(`Store location set to ${result.lat}, ${result.lng} (radius ${result.radiusMeters} m).`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof ProdGuardError || err instanceof Error ? err.message : err);
  process.exit(1);
});
