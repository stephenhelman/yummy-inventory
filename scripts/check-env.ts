// Prod guard: fails if DATABASE_URL or DIRECT_URL points at the prod Neon endpoint.
// The endpoint ID (e.g. ep-cool-name-123456) lives in scripts/prod-endpoint.txt.
// It holds no password and is not a secret.
// Bypass: the Sprint 10 prod seed only, via `--prod-confirm`.
import { config } from "dotenv";
import { readFileSync } from "node:fs";
import path from "node:path";

// Mirror what Next.js and Prisma load locally. Variables already set in the shell win.
config({ path: ".env.local", quiet: true });
config({ path: ".env", quiet: true });

const PLACEHOLDER = "REPLACE_WITH_PROD_ENDPOINT_ID";
const VARS = ["DATABASE_URL", "DIRECT_URL"] as const;

const endpoint = readFileSync(path.join(__dirname, "prod-endpoint.txt"), "utf8").trim();

if (!endpoint || endpoint === PLACEHOLDER) {
  console.warn(
    "check-env WARNING: scripts/prod-endpoint.txt still holds the placeholder.\n" +
      "  The prod guard is NOT active. Put the prod Neon endpoint ID there once Neon exists.",
  );
  process.exit(0);
}

const hits = VARS.filter((name) => process.env[name]?.includes(endpoint));

if (hits.length === 0) {
  console.log("check-env passed: no prod endpoint in DATABASE_URL or DIRECT_URL.");
  process.exit(0);
}

if (process.argv.includes("--prod-confirm")) {
  console.warn(`check-env: --prod-confirm given, allowing prod endpoint in ${hits.join(", ")}.`);
  process.exit(0);
}

console.error(
  `check-env FAILED: ${hits.join(" and ")} points at the PROD Neon endpoint (${endpoint}).\n` +
    "  Local env must point at the dev branch. Fix your .env and try again.",
);
process.exit(1);
