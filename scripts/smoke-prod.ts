// Smoke check for the freshly seeded PROD site (docs/PROD_SEED.md).
//
//   DIRECT_URL='<prod direct url>' npm run smoke:prod -- --url https://<the live site>
//
// READ-ONLY. It GETs a few public pages and runs SELECT counts through DIRECT_URL, the same URL the seed uses.
// It refuses to run unless DIRECT_URL is the PROD endpoint (so it cannot "pass" against dev by accident), and
// /status must report the environment "production" (so it cannot pass against a Preview site).
// It does not log in: a login needs the owner PIN, so that step is by hand (see PROD_SEED.md).
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../src/generated/prisma/client";
import { PLACEHOLDER, readEndpoint } from "./check-env";
import { databaseChecks, expectedFromCsv, httpChecks, printResults } from "./smoke/checks";
import { endpointOf } from "./seed/guard";

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  const url = flag(argv, "--url") ?? process.env.SMOKE_URL;
  if (!url || !/^https:\/\//.test(url)) {
    throw new Error("Give the live site address: npm run smoke:prod -- --url https://<the live site>  (https only)");
  }
  const endpoint = readEndpoint();
  if (!endpoint || endpoint === PLACEHOLDER) throw new Error("scripts/prod-endpoint.txt still holds the placeholder.");
  const directUrl = process.env.DIRECT_URL;
  if (!directUrl) throw new Error("DIRECT_URL is not set. Type the prod DIRECT_URL inline for this one command (docs/PROD_SEED.md).");
  if (!directUrl.includes(endpoint)) {
    throw new Error(`DIRECT_URL points at ${endpointOf(directUrl)}, not the prod endpoint (${endpoint}). smoke:prod checks PROD only.`);
  }
  console.log(`Smoke check: ${new URL(url).origin}  +  database ${endpointOf(directUrl)} (read-only)\n`);

  const results = await httpChecks(url, "production");
  const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: directUrl }) });
  try {
    results.push(...(await databaseChecks(db, expectedFromCsv())));
  } finally {
    await db.$disconnect();
  }
  const failed = printResults(results);
  console.log(
    failed === 0
      ? "\nSmoke check passed. Last step, by hand: open the live site, sign in as the owner, and open Admin > Review products."
      : `\nSmoke check FAILED (${failed}). Do not hand this to Gabe yet.`,
  );
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
