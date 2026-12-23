// Seed CLI (docs/SPRINT_PLAN.md section 6).
//
//   npm run db:seed:dry                 parse + report only, no database
//   npm run db:seed                     import into the database in DIRECT_URL (dev)
//   npm run db:seed -- --force          replace the catalog (locations, suppliers, products)
//   npm run db:seed -- --prod-confirm   the one prod seed (end of Sprint 4); see docs/PROD_SEED.md
//   --file <path>                       use another CSV (default data/seed/inventory.csv)
//
// The seed connects ONLY through DIRECT_URL, and the guard (scripts/seed/guard.ts) judges that same URL.
// Writes data/seed/review-report.md (gitignored) on every run.
import { PrismaNeon } from "@prisma/adapter-neon";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "../src/generated/prisma/client";
import { ProdGuardError, confirmTyped, readEndpoint } from "./check-env";
import { DEFAULT_SEED_FILE, REVIEW_REPORT_FILE } from "./seed/config";
import { SeedGuardError, decideSeedGuard, pinCameFromFile } from "./seed/guard";
import { SeedError, importIntoDatabase } from "./seed/import";
import { SeedParseError, parseSeedCsv } from "./seed/parse";
import { buildReport } from "./seed/report";

const PROJECT_ROOT = path.resolve(__dirname, "..");

function flagValue(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function writeReport(report: string) {
  const reportPath = path.join(PROJECT_ROOT, REVIEW_REPORT_FILE);
  mkdirSync(path.dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, report);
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

  // 2. The guard judges DIRECT_URL, the only URL this script connects with (see scripts/seed/guard.ts).
  const decision = decideSeedGuard({
    directUrl: process.env.DIRECT_URL,
    databaseUrl: process.env.DATABASE_URL,
    prodEndpoint: readEndpoint(),
    argv,
  });
  const directUrl = process.env.DIRECT_URL as string;
  const isProd = decision.mode === "prod";
  if (decision.mode === "dev" && !decision.armed) {
    console.warn("check-env WARNING: scripts/prod-endpoint.txt still holds the placeholder. The prod guard is NOT active.");
  }
  let ownerPin = process.env.SEED_OWNER_PIN ?? null;
  if (decision.mode === "prod") {
    // The prod owner PIN is typed for this one command. The PIN in .env is the DEV one.
    if (ownerPin) {
      const files = [".env.local", ".env"].flatMap((f) => {
        try {
          return [readFileSync(path.join(PROJECT_ROOT, f), "utf8")];
        } catch {
          return [];
        }
      });
      if (pinCameFromFile(ownerPin, files)) {
        throw new SeedError(
          "SEED_OWNER_PIN has the same value as the one in your .env file (the dev PIN). The prod owner PIN must be a brand-new PIN " +
            "that is not saved in any file. See docs/PROD_SEED.md.",
        );
      }
    }
    if (!(await confirmTyped(decision.endpoint))) {
      throw new ProdGuardError("--prod-confirm needs the prod endpoint ID typed back at an interactive terminal.");
    }
    console.warn(`PROD seed confirmed for ${decision.endpoint}.`);
  }
  console.log(`Seed target: ${decision.target} (DIRECT_URL)${force ? " [--force]" : ""}${isProd ? " [PROD]" : ""}`);
  const target = decision.target;

  // 3. Import. The seed connects with the direct URL, not the pooled one.
  const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: directUrl }) });
  try {
    if (isProd) {
      // Prod gets its tables from the Production deploy (migrate deploy). Seeding before that cannot work.
      try {
        await db.product.count();
      } catch {
        throw new SeedError("The prod database has no tables yet. Merge to main and let the Production deploy finish first (docs/PROD_SEED.md).");
      }
    }
    const summary = await importIntoDatabase(db, result, { force, ownerPin, isProd });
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
  else if (err instanceof SeedError || err instanceof ProdGuardError || err instanceof SeedGuardError) console.error(err.message);
  else console.error(err);
  process.exit(1);
});
