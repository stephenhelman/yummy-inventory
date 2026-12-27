// Count rules (docs/SPRINT_PLAN.md section 4, "Count sessions"). Pure: used by the count screen, the server
// and scripts/check-count.ts. No database and no Node-only code.
import { Prisma } from "@/generated/prisma/browser";
import { fromStoreLocal, formatStore, STORE_TZ } from "@/lib/time";

const Dec = Prisma.Decimal;
type D = InstanceType<typeof Dec>;

const MINUTE = 60_000;

/** Every time limit of a count session, in one place. */
export const COUNT_TIMING = {
  /** The server accepts an entry counted from this long BEFORE its location check... */
  acceptBeforeCheckMs: 5 * MINUTE,
  /** ...to this long AFTER it. */
  acceptAfterCheckMs: 120 * MINUTE,
  /** The screen asks for a new check after this long, only when online. */
  recheckAfterMs: 30 * MINUTE,
  /** How far ahead of the server a phone's countedAt may be. */
  futureSkewMs: 5 * MINUTE,
} as const;

/** Entries in one sync request. */
export const MAX_BATCH = 100;
/** Largest quantity accepted, in count units. */
export const MAX_QUANTITY = new Dec(99999);
/** "My recent counts" and corrections: today and the two store days before it. */
export const RECENT_DAYS = 3;

// ---------- which products can be counted ----------

/** Prisma `where` for products on the count screen. needsReview and TRACK_ONLY products count too. */
export const COUNTABLE_WHERE = { active: true, countUnit: { not: null }, location: { active: true } } as const;
/** Prisma `where` for "N items can't be counted yet". */
export const UNCOUNTABLE_WHERE = { active: true, countUnit: null, location: { active: true } } as const;

export function isCountable(p: { active: boolean; countUnit: string | null; location: { active: boolean } }): boolean {
  return p.active && p.location.active && p.countUnit !== null;
}

// ---------- quantities ----------

/** Full order units plus loose count units are offered only when one order unit holds more than one. */
export function hasFullUnits(packSize: D | null | undefined): packSize is D {
  return !!packSize && packSize.gt(1);
}

const FULL_TEXT = /^\d+$/;
// What a phone's decimal pad can produce: "2", "2.5", "2.", ".5" (a comma is turned into a point first).
const LOOSE_TEXT = /^(\d+(\.\d{0,3})?|\.\d{1,3})$/;

export type Combined =
  | { kind: "empty" } // untouched: nothing is submitted
  | { kind: "ok"; quantity: D }
  | { kind: "invalid"; field: "full" | "loose" | "total" };

/**
 * The typed fields -> one quantity in count units. Without full units only `loose` is used.
 * One field filled and the other empty counts the empty one as 0.
 */
export function combineQuantity(input: { full: string; loose: string }, packSize: D | null): Combined {
  const full = hasFullUnits(packSize) ? input.full.trim() : "";
  const loose = input.loose.trim().replace(",", ".");
  if (full === "" && loose === "") return { kind: "empty" };
  if (full !== "" && !FULL_TEXT.test(full)) return { kind: "invalid", field: "full" };
  if (loose !== "" && !LOOSE_TEXT.test(loose)) return { kind: "invalid", field: "loose" };

  let quantity = new Dec(loose === "" ? 0 : loose);
  if (full !== "" && hasFullUnits(packSize)) quantity = quantity.plus(new Dec(full).mul(packSize));
  quantity = quantity.toDecimalPlaces(3);
  return quantity.gt(MAX_QUANTITY) ? { kind: "invalid", field: "total" } : { kind: "ok", quantity };
}

/** The server's check of a quantity on the wire: a plain string, 0 to 99999, at most 3 decimals. */
export function parseQuantityString(raw: unknown): D | null {
  if (typeof raw !== "string" || !/^\d{1,9}(\.\d{1,3})?$/.test(raw)) return null;
  const value = new Dec(raw);
  return value.gt(MAX_QUANTITY) ? null : value;
}

/** A stored total back into full units and loose, for display. Null when the product has no full units. */
export function splitQuantity(quantity: D, packSize: D | null): { full: D; loose: D } | null {
  if (!hasFullUnits(packSize)) return null;
  const full = quantity.div(packSize).floor();
  return { full, loose: quantity.minus(full.mul(packSize)) };
}

/**
 * The - and + buttons. From empty, + gives 1 and - does nothing, so a 0 is never made by accident
 * from an untouched field. Never goes below 0 or above the maximum. Unreadable text is left alone.
 */
export function stepValue(text: string, delta: 1 | -1): string {
  const t = text.trim().replace(",", ".");
  if (t === "") return delta > 0 ? "1" : "";
  if (!LOOSE_TEXT.test(t)) return text;
  const next = Dec.min(Dec.max(new Dec(t).plus(delta), 0), MAX_QUANTITY);
  return next.toString();
}

// ---------- location checks ----------

/** A blocked check also writes a GeoCheck row, so the result matters, not only who owns the row. */
export function acceptsCheckReason(reason: string, role: "STAFF" | "MANAGER" | "OWNER"): boolean {
  return role === "STAFF" ? reason === "OK" : reason === "EXEMPT";
}

/**
 * May this location check be used by the person now signed in? It must be theirs, and made in a session
 * on the same device (the current session, or an earlier one on this phone).
 */
export function checkBelongsTo(
  check: { userId: string; session: { userId: string; deviceId: string } },
  current: { userId: string; deviceId: string },
): boolean {
  return (
    check.userId === current.userId &&
    check.session.userId === current.userId &&
    check.session.deviceId === current.deviceId
  );
}

export function withinCheckWindow(countedAt: Date, checkedAt: Date): boolean {
  const after = countedAt.getTime() - checkedAt.getTime();
  return after >= -COUNT_TIMING.acceptBeforeCheckMs && after <= COUNT_TIMING.acceptAfterCheckMs;
}

export function isInFuture(countedAt: Date, now: Date): boolean {
  return countedAt.getTime() - now.getTime() > COUNT_TIMING.futureSkewMs;
}

/**
 * Must the screen ask for a new location check before taking input for `locationId`? Yes with no check or
 * after switching location. A check older than 30 minutes is re-asked only when online: a new one cannot
 * be made offline.
 */
export function needsRecheck(
  check: { locationId: string; checkedAt: number } | null,
  args: { locationId: string; now: number; online: boolean },
): boolean {
  if (!check || check.locationId !== args.locationId) return true;
  return args.online && args.now - check.checkedAt >= COUNT_TIMING.recheckAfterMs;
}

// ---------- recent counts and corrections ----------

/** 00:00 store time on the oldest day still shown and correctable. */
export function recentCutoff(now: Date, tz: string = STORE_TZ): Date {
  const [y, m, d] = formatStore(now, "yyyy-MM-dd", tz).split("-").map(Number);
  return fromStoreLocal(y, m, d - (RECENT_DAYS - 1), 0, 0, tz);
}

export function canStillCorrect(countedAt: Date, now: Date): boolean {
  return countedAt.getTime() >= recentCutoff(now).getTime();
}
