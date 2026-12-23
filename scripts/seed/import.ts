// The seed's database write (docs/SPRINT_PLAN.md section 6), split from the CLI so check:admin can call it.
import type { PrismaClient } from "../../src/generated/prisma/client";
import { hashPin, validatePinFormat } from "../../src/lib/auth/pin";
import { toDecimalOrNull } from "../../src/lib/decimal";
import { OWNER_NAME, STORE_NAME } from "./config";
import { prodCatalogBlockers } from "./guard";
import type { SeedParseResult } from "./parse";

export class SeedError extends Error {}

export async function importIntoDatabase(
  db: PrismaClient,
  result: SeedParseResult,
  opts: { force: boolean; ownerPin: string | null; /** True for a prod run: --force is impossible and the catalog must be empty. */ isProd?: boolean },
) {
  // Defence in depth: these hold even if the CLI guard is bypassed by calling this function directly.
  if (opts.isProd && opts.force) throw new SeedError("--force is never allowed against prod. The prod seed runs once, into an empty catalog.");
  const [productCount, locationCount, supplierCount] = await Promise.all([db.product.count(), db.location.count(), db.supplier.count()]);
  if (opts.isProd) {
    const blocked = prodCatalogBlockers({ products: productCount, locations: locationCount, suppliers: supplierCount });
    if (blocked) throw new SeedError(blocked);
  } else if (productCount > 0 && !opts.force) {
    throw new SeedError(
      `${productCount} products already exist. The seed refuses to run again without --force.\n` +
        "  --force replaces the catalog (locations, suppliers, products). Users and settings are kept.",
    );
  }

  // The owner must exist or be creatable BEFORE we start writing.
  const existingOwner = await db.user.findFirst({ where: { role: "OWNER" } });
  let ownerPinHash: string | null = null;
  if (!existingOwner) {
    if (!opts.ownerPin) {
      throw new SeedError("SEED_OWNER_PIN is not set. It is required to create the OWNER user (6 digits).");
    }
    const format = validatePinFormat(opts.ownerPin, "OWNER");
    if (!format.ok) {
      throw new SeedError(
        `SEED_OWNER_PIN is not valid (${format.error}). Use 6 digits that are not all the same and not a straight sequence.`,
      );
    }
    ownerPinHash = await hashPin(opts.ownerPin);
  }

  const summary = await db.$transaction(
    async (tx) => {
      const store = (await tx.store.findFirst()) ?? (await tx.store.create({ data: { name: STORE_NAME } }));

      if (opts.force) {
        await tx.productSupplier.deleteMany({ where: { product: { storeId: store.id } } });
        await tx.product.deleteMany({ where: { storeId: store.id } });
        await tx.supplier.deleteMany({ where: { storeId: store.id } });
        await tx.location.deleteMany({ where: { storeId: store.id } });
      }

      const owner =
        existingOwner ??
        (await tx.user.create({
          data: { storeId: store.id, name: OWNER_NAME, role: "OWNER", pinHash: ownerPinHash!, locale: "en" },
        }));

      // Defaults: Sunday 20:00, inactive, no recipients (column defaults).
      await tx.reportSettings.upsert({ where: { storeId: store.id }, update: {}, create: { storeId: store.id } });

      const locations = await tx.location.createManyAndReturn({
        data: result.locations.map((l) => ({ storeId: store.id, name: l.name, slug: l.slug, sortOrder: l.sortOrder })),
      });
      const locationIdBySlug = new Map(locations.map((l) => [l.slug, l.id]));

      const suppliers = await tx.supplier.createManyAndReturn({
        data: result.suppliers.map((s) => ({ storeId: store.id, name: s.name, kind: s.kind })),
      });
      const supplierIdByName = new Map(suppliers.map((s) => [s.name, s.id]));

      // Every product imports as TRACK_ONLY and needsReview (units are never guessed).
      const products = await tx.product.createManyAndReturn({
        data: result.products.map((p) => ({
          storeId: store.id,
          name: p.name,
          locationId: locationIdBySlug.get(p.locationSlug)!,
          sortOrder: p.sortOrder,
          orderUnit: p.orderUnit,
          par: toDecimalOrNull(p.par),
          cadence: p.cadence,
          orderType: "TRACK_ONLY" as const,
          notes: p.notes,
          needsReview: true,
          reviewReasons: p.reasons,
        })),
      });
      // (locationId, sortOrder) is unique by construction, so it identifies each created row.
      const productIdByKey = new Map(products.map((p) => [`${p.locationId}:${p.sortOrder}`, p.id]));

      const links = result.products.flatMap((p) => {
        const productId = productIdByKey.get(`${locationIdBySlug.get(p.locationSlug)!}:${p.sortOrder}`);
        if (!productId) throw new SeedError(`Internal error: product row ${p.row} was not created.`);
        return p.suppliers.map((name, i) => ({ productId, supplierId: supplierIdByName.get(name)!, isPrimary: i === 0 }));
      });
      await tx.productSupplier.createMany({ data: links });

      // App rule asserted here: exactly one primary supplier per product that has suppliers.
      const withSuppliers = result.products.filter((p) => p.suppliers.length > 0).length;
      const primaries = await tx.productSupplier.count({
        where: { isPrimary: true, product: { storeId: store.id } },
      });
      if (primaries !== withSuppliers) {
        throw new SeedError(`Primary supplier check failed: ${primaries} primaries for ${withSuppliers} products.`);
      }

      const counts = {
        locations: locations.length,
        suppliers: suppliers.length,
        products: products.length,
        productSuppliers: links.length,
      };
      await tx.auditLog.create({
        data: {
          storeId: store.id,
          userId: owner.id,
          action: opts.force ? "seed.import.force" : "seed.import",
          entityType: "Store",
          entityId: store.id,
          after: { file: result.sourceFile, ...counts },
        },
      });

      return { ...counts, ownerCreated: !existingOwner };
    },
    { maxWait: 20_000, timeout: 120_000 },
  );

  return summary;
}
