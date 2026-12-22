import bcrypt from "bcryptjs";
import type { Role } from "@/generated/prisma/client";

// Sprint 1: format rules and hashing only. Sprint 2 extends this file
// (verification, atomic lockout) and does not replace it.

/** bcrypt work factor. The cost is stored inside each hash, so it can be raised later. */
export const PIN_BCRYPT_COST = 12;

export type PinFormatError = "NOT_DIGITS" | "WRONG_LENGTH" | "ALL_SAME" | "SEQUENCE";
export type PinFormatResult = { ok: true } | { ok: false; error: PinFormatError };

/** STAFF use 4 digits; MANAGER and OWNER use 6. */
export function pinLengthFor(role: Role): number {
  return role === "STAFF" ? 4 : 6;
}

/** True when every digit is one more (or one less) than the previous: 1234, 654321. */
function isStraightSequence(pin: string): boolean {
  const digits = [...pin].map(Number);
  const step = digits[1] - digits[0];
  if (step !== 1 && step !== -1) return false;
  return digits.every((d, i) => i === 0 || d - digits[i - 1] === step);
}

export function validatePinFormat(pin: string, role: Role): PinFormatResult {
  if (!/^\d+$/.test(pin)) return { ok: false, error: "NOT_DIGITS" };
  if (pin.length !== pinLengthFor(role)) return { ok: false, error: "WRONG_LENGTH" };
  if (new Set(pin).size === 1) return { ok: false, error: "ALL_SAME" };
  if (isStraightSequence(pin)) return { ok: false, error: "SEQUENCE" };
  return { ok: true };
}

/** Hash a PIN for storage. Never log or return the plain PIN. */
export async function hashPin(pin: string): Promise<string> {
  return bcrypt.hash(pin, PIN_BCRYPT_COST);
}
