// The prod-seed guard, as pure functions so check:admin can prove every combination without a database.
// docs/PROD_SEED.md is the procedure; docs/SPRINT_PLAN.md section 6 is the rule.
//
// The seed connects ONLY through DIRECT_URL. So DIRECT_URL is the one URL that decides what this run is:
//   - DIRECT_URL is the prod endpoint  -> a prod run: needs --prod-confirm and a typed endpoint ID,
//                                          never --force, and only into an empty catalog.
//   - DIRECT_URL is anything else      -> a dev run: --prod-confirm is REFUSED (a run must not claim prod
//                                          while writing somewhere else).
//   - DATABASE_URL names prod but DIRECT_URL does not -> refused as a mismatch (the seed never uses
//                                          DATABASE_URL, but a prod URL left in the shell means a mixed-up setup).
// DATABASE_URL pointing at dev while DIRECT_URL points at prod is allowed: that is exactly the prod-seed
// setup (local .env is dev, the prod DIRECT_URL is typed for that one command).
import { parse } from "dotenv";
import { PLACEHOLDER } from "../check-env";

export class SeedGuardError extends Error {}

/** Endpoint ID (e.g. ep-cool-name-123456) from a connection string. Never includes credentials. */
export function endpointOf(url: string): string {
  return new URL(url).hostname.split(".")[0].replace(/-pooler$/, "");
}

export interface SeedGuardInput {
  directUrl: string | undefined;
  databaseUrl: string | undefined;
  /** The contents of scripts/prod-endpoint.txt. */
  prodEndpoint: string;
  argv: string[];
}

export type SeedGuardDecision =
  | { mode: "dev"; target: string; armed: boolean }
  | { mode: "prod"; target: string; endpoint: string };

export function decideSeedGuard(input: SeedGuardInput): SeedGuardDecision {
  const { directUrl, databaseUrl, argv } = input;
  const endpoint = input.prodEndpoint.trim();
  const armed = endpoint !== "" && endpoint !== PLACEHOLDER;
  const confirm = argv.includes("--prod-confirm");
  const force = argv.includes("--force");

  if (!directUrl) throw new SeedGuardError("DIRECT_URL is not set. The seed connects only through DIRECT_URL.");
  let target: string;
  try {
    target = endpointOf(directUrl);
  } catch {
    throw new SeedGuardError("DIRECT_URL is not a valid connection string.");
  }

  if (!armed) {
    if (confirm) {
      throw new SeedGuardError("--prod-confirm needs the prod endpoint ID in scripts/prod-endpoint.txt, and it still holds the placeholder.");
    }
    return { mode: "dev", target, armed: false };
  }

  const directIsProd = directUrl.includes(endpoint);
  const databaseIsProd = Boolean(databaseUrl && databaseUrl.includes(endpoint));

  if (!directIsProd) {
    if (databaseIsProd) {
      throw new SeedGuardError(
        `DATABASE_URL points at the PROD endpoint (${endpoint}) but DIRECT_URL (${target}), the only URL the seed uses, does not. ` +
          "Fix your environment so it is clear which database this is.",
      );
    }
    if (confirm) {
      throw new SeedGuardError(
        `--prod-confirm was given but DIRECT_URL points at ${target}, not the prod endpoint (${endpoint}). ` +
          "This run would write to that database while claiming to be a prod seed, so it is refused.",
      );
    }
    return { mode: "dev", target, armed: true };
  }

  if (force) {
    throw new SeedGuardError("--force is never allowed against prod. The prod seed runs once, into an empty catalog.");
  }
  if (!confirm) {
    throw new SeedGuardError(
      `DIRECT_URL points at the PROD endpoint (${endpoint}). Seeding prod needs --prod-confirm and the endpoint ID typed back. ` +
        "See docs/PROD_SEED.md.",
    );
  }
  return { mode: "prod", target, endpoint };
}

/** A prod seed only ever fills an EMPTY catalog. Returns why it must stop, or null when it may go on. */
export function prodCatalogBlockers(counts: { products: number; locations: number; suppliers: number }): string | null {
  const found = [
    counts.products > 0 ? `${counts.products} products` : null,
    counts.locations > 0 ? `${counts.locations} locations` : null,
    counts.suppliers > 0 ? `${counts.suppliers} suppliers` : null,
  ].filter(Boolean);
  if (found.length === 0) return null;
  return (
    `The prod database already has ${found.join(", ")}. The prod seed refuses to run again, with or without --force: ` +
    "a re-seed would wipe real review work. Fix the catalog in the app instead."
  );
}

/**
 * Did this PIN come from a local env file? The prod owner PIN must be typed for that one command, never read
 * from .env (which holds the dev PIN). `files` are the raw contents of .env and .env.local.
 */
export function pinCameFromFile(pin: string, files: string[]): boolean {
  return files.some((text) => parse(text).SEED_OWNER_PIN === pin);
}
