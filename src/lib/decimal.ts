import { Prisma } from "@/generated/prisma/client";

type Decimal = Prisma.Decimal;
const Decimal = Prisma.Decimal;

// Prisma returns Decimal(10,3) columns (par, packSize, quantity) as Decimal objects.
// Convert at the edges: to Decimal on the way into the database, to string or number
// on the way out to JSON or the screen. Do money-free math (like order quantities) in Decimal.

export type DecimalInput = Decimal | string | number;

export function toDecimal(value: DecimalInput): Decimal {
  return new Decimal(value);
}

/** Null-safe: null and undefined stay null. */
export function toDecimalOrNull(value: DecimalInput | null | undefined): Decimal | null {
  return value === null || value === undefined ? null : toDecimal(value);
}

/** Plain string without trailing zeros: "2.500" -> "2.5", "6.000" -> "6". For JSON, CSV and display. */
export function decimalToString(value: Decimal | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value.toDecimalPlaces(3).toString();
}

/** JS number for UI controls. Fine for display; keep math in Decimal. */
export function decimalToNumber(value: Decimal | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return value.toNumber();
}

/** Parse user text like "2", "2.5" or "2,5". Returns null for empty or invalid input. */
export function parseDecimalText(text: string): Decimal | null {
  const cleaned = text.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return new Decimal(cleaned);
}
