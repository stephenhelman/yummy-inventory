// Seed CLI (docs/SPRINT_PLAN.md section 6).
//
//   npm run db:seed:dry                 parse + report only, no database
//   npm run db:seed                     import into the database in DIRECT_URL (dev)
//   npm run db:seed -- --force          replace the catalog (locations, suppliers, products)
//   npm run db:seed -- --prod-confirm   Sprint 10 only; prod DIRECT_URL set inline in that one command
//   --file <path>                       use another CSV (default data/seed/inventory.csv)
//
// Writes data/seed/review-report.md (gitignored) on every run.
import { PrismaNeon } from "@prisma/adapter-neon";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "../src/generated/prisma/client";
import { hashPin, validatePinFormat } from "../src/lib/auth/pin";
import { toDecimalOrNull } from "../src/lib/decimal";
import { ProdGuardError, assertNotProd } from "./check-env";
import {
  DEFAULT_SEED_FILE,
  OWNER_NAME,
  REVIEW_REPORT_FILE,
  STORE_NAME,
} from "./seed/config";
import { SeedParseError, parseSeedCsv, type SeedParseResult } from "./seed/parse";
import { buildReport } from "./seed/report";

const PROJECT_ROOT = path.resolve(__dirname, "..");

class SeedError extends Error {}

function flagValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** Endpoint ID (e.g. ep-cool-name-123456) from a connection string. Never includes credentials. */
function endpointOf(url: string): string {
  return new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");
}

function writeReport(report: string) {
  const reportPath = path.join(PROJECT_ROOT, REVIEW_REPORT_FILE);
  mkdirSync(path.dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, report);
}

async function importIntoDatabase(
  db: PrismaClient,
  result: SeedParseResult,
  opts: { force: boolean; ownerPin: string | null },
) {
  const productCount = await db.product.count();
  if (productCount > 0 && !opts.force) {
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

async function main(argv: string[]) {
  const dryRun = argv.includes("--dry-run");
  const force = argv.includes("--force");

  // 1. Parse and validate the CSV in memory. A bad row stops everything before any database access.
  const file = path.resolve(PROJECT_ROOT, flagValue(argv, "--file") ?? DEFAULT_SEED_FILE);
  const result = parseSeedCsv(readFileSync(file, "utf8"), path.relative(PROJECT_ROOT, file));

  if (dryRun) {
    const report = buildReport(result, { mode: "dry run", target: "no database (dry run)", generatedAt: new Date() });
    writeReport(report);
    console.log(report);
    console.log(`Report written to ${REVIEW_REPORT_FILE}`);
    return;
  }

  // 2. Prod guard (the only place --prod-confirm is honoured), then the target.
  await assertNotProd(argv);
  const directUrl = process.env.DIRECT_URL;
  if (!directUrl) throw new SeedError("DIRECT_URL is not set.");
  const target = endpointOf(directUrl);
  console.log(`Seed target: ${target} (DIRECT_URL)${force ? " [--force]" : ""}`);

  // 3. Import. The seed connects with the direct URL, not the pooled one.
  const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: directUrl }) });
  try {
    const summary = await importIntoDatabase(db, result, { force, ownerPin: process.env.SEED_OWNER_PIN ?? null });
    const report = buildReport(result, {
      mode: force ? "import --force" : "import",
      target,
      generatedAt: new Date(),
    });
    writeReport(report);
    console.log(report);
    console.log(
      `Imported: ${summary.locations} locations, ${summary.suppliers} suppliers, ${summary.products} products, ` +
        `${summary.productSuppliers} supplier links. Owner ${summary.ownerCreated ? "created" : "already existed (unchanged)"}.`,
    );
    console.log(`Report written to ${REVIEW_REPORT_FILE}`);
  } finally {
    await db.$disconnect();
  }
}

main(process.argv.slice(2)).catch((err: unknown) => {
  if (err instanceof SeedParseError) console.error(`Seed parse error: ${err.message}`);
  else if (err instanceof SeedError || err instanceof ProdGuardError) console.error(err.message);
  else console.error(err);
  process.exit(1);
});
