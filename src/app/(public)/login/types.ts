/** What the login action returns on failure (success redirects). Serializable. */
export type LoginActionResult =
  | { ok: false; code: "INVALID_CREDENTIALS" }
  | { ok: false; code: "WRONG_PIN"; attemptsLeft: number }
  | { ok: false; code: "LOCKED"; lockedUntil: string | null } // ISO time
  | { ok: false; code: "DEVICE_LIMIT" }
  | { ok: false; code: "NOT_INSTALLED" }
  | { ok: false; code: "GEO_BLOCKED"; reason: "OUTSIDE" | "DENIED" | "UNAVAILABLE"; detail: string | null }
  | { ok: false; code: "ERROR" };
