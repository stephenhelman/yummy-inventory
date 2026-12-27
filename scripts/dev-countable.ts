// Dev-only: give uncountable products made-up units so the count screen can be rehearsed
// (docs/ENVIRONMENTS.md). THIS IS REHEARSAL DATA, not reviewed units.
//
//   npm run dev:countable -- --dry-run
//   npm run dev:countable                              every uncountable product
//   npm run dev:countable -- --location "Kitchen Area"
//
// Only products with no count unit are touched. Each gets countUnit "pcs"; every third one also gets
// packSize 12, so both kinds of count input show up. needsReview is left as it is, and reviewed units are
// never overwritten. Saved through the same code as the product form (lenient Save, as the Owner), so each
// change writes an AuditLog row, and par is recomputed from the target as it would be in the app.
// Same guards as dev-user.ts: prod guard, refuses VERCEL_ENV=production, never accepts --prod-confirm.
import { ProdGuardError, assertNotProd } from "./check-env";

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--prod-confirm")) throw new Error("dev:countable is dev-only. --prod-confirm is not accepted.");
  if (process.env.VERCEL_ENV === "production") throw new Error("Refusing to run: VERCEL_ENV=production.");

  await assertNotProd(["node", "dev-countable"]);

  const dryRun = argv.includes("--dry-run");
  const locationName = flag(argv, "--location");
  if (argv.includes("--location") && !locationName) throw new Error('Usage: --location "<name>"');

  // Load the database only after the guard has passed.
  const { db } = await import("../src/lib/db");
  try {
    const store = await db.store.findFirstOrThrow({ select: { id: true } });
    const owner = await db.user.findFirst({
      where: { storeId: store.id, role: "OWNER", active: true },
      orderBy: { createdAt: "asc" },
    });
    if (!owner) throw new Error("No active OWNER to act as. Run db:seed first.");

    let locationId: string | undefined;
    if (locationName) {
      const location = await db.location.findFirst({
        where: { storeId: store.id, name: { equals: locationName, mode: "insensitive" } },
        select: { id: true },
      });
      if (!location) throw new Error(`No location named "${locationName}".`);
      locationId = location.id;
    }

    const { PRODUCT_INCLUDE, saveProductChanges, toFormState } = await import("../src/lib/admin/products");
    const { UNCOUNTABLE_WHERE } = await import("../src/lib/count/rules");

    const products = await db.product.findMany({
      where: { ...UNCOUNTABLE_WHERE, storeId: store.id, locationId },
      include: PRODUCT_INCLUDE,
      orderBy: [{ location: { sortOrder: "asc" } }, { sortOrder: "asc" }],
    });
    if (dryRun) {
      console.log(`Dry run: ${products.length} product(s) would get rehearsal units. Nothing was changed.`);
      return;
    }

    const actor = { id: owner.id, storeId: owner.storeId, role: owner.role };
    const ctx = {
      actor,
      // Only actor and db are read by the save.
      user: { ...actor, name: owner.name, locale: owner.locale, sessionId: "", deviceId: "", expiresAt: new Date() },
      db,
      now: new Date(),
    };

    let changed = 0;
    const failed: string[] = [];
    for (const [i, row] of products.entries()) {
      const form = {
        ...toFormState(row),
        orderType: row.orderType, // the form would otherwise suggest one for an untouched import
        countUnit: "pcs",
        packSize: i % 3 === 0 ? "12" : "",
      };
      try {
        await saveProductChanges(ctx, { productId: row.id, version: row.updatedAt.toISOString(), form, clear: false });
        changed++;
      } catch (err) {
        failed.push(`${row.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    console.log(`Gave rehearsal units to ${changed} of ${products.length} product(s).`);
    if (failed.length > 0) {
      console.error(`Not changed:\n  ${failed.join("\n  ")}`);
      process.exitCode = 1;
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof ProdGuardError || err instanceof Error ? err.message : err);
  process.exit(1);
});
