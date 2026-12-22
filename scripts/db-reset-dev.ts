// The ONLY supported way to reset the dev database (docs/ENVIRONMENTS.md).
//
//   npm run db:reset:dev              drop everything, re-apply migrations, re-seed
//   npm run db:reset:dev -- --dry-run run every check and print the target, change nothing
//
// Order: prod guard, refuse production, both URLs must name the same dev endpoint, the owner PIN
// is validated BEFORE anything is dropped, then `prisma migrate reset --force`, then the seed.
// There is no --prod-confirm here: this script never runs against prod.
import { spawnSync } from "node:child_process";
import { ProdGuardError, assertNotProd } from "./check-env";
import { validatePinFormat } from "../src/lib/auth/pin-rules";

function endpointOf(name: string): string {
  const url = process.env[name];
  if (!url) throw new Error(`${name} is not set. Check your .env.`);
  return new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");
}

function run(label: string, args: string[]) {
  console.log(`\n> ${label}`);
  const r = spawnSync("npx", args, { stdio: "inherit", env: process.env });
  if (r.status !== 0) {
    console.error(`${label} failed (exit ${r.status ?? "signal"}).`);
    process.exit(r.status ?? 1);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");

  if (argv.includes("--prod-confirm")) {
    throw new Error("db:reset:dev never runs against prod. --prod-confirm is not accepted.");
  }
  if (process.env.VERCEL_ENV === "production") {
    throw new Error("Refusing to run: VERCEL_ENV=production.");
  }

  await assertNotProd(["node", "db-reset-dev"]);

  const direct = endpointOf("DIRECT_URL");
  const pooled = endpointOf("DATABASE_URL");
  if (direct !== pooled) {
    throw new Error(`DATABASE_URL (${pooled}) and DIRECT_URL (${direct}) name different endpoints. Fix .env.`);
  }

  const pin = process.env.SEED_OWNER_PIN;
  if (!pin) {
    throw new Error("SEED_OWNER_PIN is not set. The reset would wipe the owner and the seed could not recreate it.");
  }
  const pinCheck = validatePinFormat(pin, "OWNER");
  if (!pinCheck.ok) {
    throw new Error(`SEED_OWNER_PIN is not a valid owner PIN (${pinCheck.error}). Nothing was changed.`);
  }

  console.log(`\nTARGET: dev database, endpoint ${direct}`);
  console.log("This drops ALL tables and data on that database, then re-applies migrations and re-seeds.");

  if (dryRun) {
    console.log("\n--dry-run: all checks passed. Nothing was changed.");
    return;
  }

  run("prisma migrate reset --force", ["prisma", "migrate", "reset", "--force"]);
  run("seed", ["tsx", "scripts/seed.ts"]);
  console.log("\nDev reset complete. Create test users with: npm run dev:user -- --name ... --role STAFF --pin ...");
}

main().catch((err: unknown) => {
  console.error(err instanceof ProdGuardError || err instanceof Error ? err.message : err);
  process.exit(1);
});
