// Environment rules for auth. The dev-only browser STAFF login flag must be impossible
// to enable in production, so this is checked in three places:
//   1. here, at import time (throws if the flag is set while VERCEL_ENV=production)
//   2. browserStaffLoginAllowed() (false in any production build)
//   3. scripts/vercel-build.sh (fails the Production build if the variable exists)

type Env = Record<string, string | undefined>;

export function assertAuthEnv(env: Env = process.env): void {
  if (env.VERCEL_ENV === "production" && env.ALLOW_BROWSER_STAFF_LOGIN !== undefined) {
    throw new Error("ALLOW_BROWSER_STAFF_LOGIN must not be set in production.");
  }
}

/** Dev/Preview only: lets STAFF log in from a normal browser tab. Never true in production. */
export function browserStaffLoginAllowed(env: Env = process.env): boolean {
  if (env.ALLOW_BROWSER_STAFF_LOGIN !== "true") return false;
  if (env.VERCEL_ENV === "production") return false;
  // A production build running somewhere other than Vercel (`next start`) also stays off.
  if (env.NODE_ENV === "production" && !env.VERCEL_ENV) return false;
  return true;
}

/** `Secure` cookies need HTTPS. Local `next dev` runs on http://localhost, so allow it off there. */
export function cookieSecure(env: Env = process.env): boolean {
  return env.NODE_ENV === "production";
}

assertAuthEnv();
