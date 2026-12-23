// Prod guard: fails if DATABASE_URL or DIRECT_URL points at the prod Neon endpoint.
// The endpoint ID (e.g. ep-cool-name-123456) lives in scripts/prod-endpoint.txt.
// It holds no password and is not a secret.
//
// Two ways to use it:
//   CLI:     `tsx scripts/check-env.ts` (runs before `dev` and `db:migrate:dev`)
//   Import:  `await assertNotProd(process.argv)` (the seed calls this itself, so that
//            `npm run db:seed -- --prod-confirm` reaches the guard)
//
// Bypass: only with `--prod-confirm`, and then the endpoint ID must be typed back
// at an interactive prompt (Sprint 10 prod seed).
import { config } from "dotenv";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";

// Mirror what Next.js and Prisma load locally. Variables already set in the shell win.
config({ path: ".env.local", quiet: true });
config({ path: ".env", quiet: true });

export const PLACEHOLDER = "REPLACE_WITH_PROD_ENDPOINT_ID";
const VARS = ["DATABASE_URL", "DIRECT_URL"] as const;

export type ProdGuardResult =
  | { status: "placeholder" } // guard not armed yet
  | { status: "clear" } // no prod endpoint in use
  | { status: "prod-confirmed"; endpoint: string; vars: string[] }; // prod allowed on purpose

export class ProdGuardError extends Error {}

export function readEndpoint(): string {
  return readFileSync(path.join(__dirname, "prod-endpoint.txt"), "utf8").trim();
}

/** Typed confirmation. Fails when there is no terminal to type into. */
export async function confirmTyped(endpoint: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      `You are about to use the PROD database (${endpoint}).\nType the endpoint ID to continue: `,
    );
    return answer.trim() === endpoint;
  } finally {
    rl.close();
  }
}

export async function assertNotProd(argv: string[] = process.argv): Promise<ProdGuardResult> {
  const endpoint = readEndpoint();

  if (!endpoint || endpoint === PLACEHOLDER) {
    console.warn(
      "check-env WARNING: scripts/prod-endpoint.txt still holds the placeholder.\n" +
        "  The prod guard is NOT active. Put the prod Neon endpoint ID there once Neon exists.",
    );
    return { status: "placeholder" };
  }

  const hits = VARS.filter((name) => process.env[name]?.includes(endpoint));
  if (hits.length === 0) {
    console.log("check-env passed: no prod endpoint in DATABASE_URL or DIRECT_URL.");
    return { status: "clear" };
  }

  if (!argv.includes("--prod-confirm")) {
    throw new ProdGuardError(
      `check-env FAILED: ${hits.join(" and ")} points at the PROD Neon endpoint (${endpoint}).\n` +
        "  Local env must point at the dev branch. Fix your .env and try again.",
    );
  }

  if (!(await confirmTyped(endpoint))) {
    throw new ProdGuardError(
      "check-env FAILED: --prod-confirm needs the prod endpoint ID typed back at an interactive terminal.",
    );
  }

  console.warn(`check-env: prod confirmed for ${hits.join(", ")}.`);
  return { status: "prod-confirmed", endpoint, vars: [...hits] };
}

// CLI entry. Does not run when this file is imported.
if (require.main === module) {
  assertNotProd(process.argv).catch((err: unknown) => {
    if (err instanceof ProdGuardError) {
      console.error(err.message);
    } else {
      console.error(err);
    }
    process.exit(1);
  });
}
