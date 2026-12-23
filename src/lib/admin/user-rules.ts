// User form input and PIN issue mapping. Pure: no bcrypt, no database, so the browser can use it for live hints.
import type { Role } from "@/generated/prisma/client";
import { isRole, canManage } from "@/lib/auth/roles";
import { pinLengthFor, validatePinFormat } from "@/lib/auth/pin-rules";
import { LIMITS, type Issue } from "./product-rules";

export const USER_LOCALES = ["en", "es"] as const;
export type UserLocale = (typeof USER_LOCALES)[number];

export interface UserFormState {
  name: string;
  role: string;
  locale: string;
  active: boolean;
  /** Create: required. Edit: only used when a role change needs a PIN of a different length. */
  pin: string;
}

export interface UserInput {
  name: string;
  role: Role;
  locale: UserLocale;
  active: boolean;
  pin: string | null;
}

/** Map a PIN format failure to the issue the form shows next to `field`. */
export function pinFormatIssues(pin: string, role: Role, field: "pin" | "newPin"): Issue[] {
  const r = validatePinFormat(pin, role);
  if (r.ok) return [];
  const code = { NOT_DIGITS: "PIN_NOT_DIGITS", WRONG_LENGTH: "PIN_WRONG_LENGTH", ALL_SAME: "PIN_ALL_SAME", SEQUENCE: "PIN_SEQUENCE" }[r.error] as Issue["code"];
  return [{ field, code }];
}

/** Types and ranges only. Whether this person may do it, and whether the PIN fits the role, is the server's job. */
export function parseUserInput(raw: unknown): { ok: true; value: UserInput } | { ok: false; issues: Issue[] } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const issues: Issue[] = [];
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!name) issues.push({ field: "name", code: "NAME_REQUIRED" });
  else if (name.length > LIMITS.name) issues.push({ field: "name", code: "NAME_TOO_LONG" });
  const role = isRole(r.role) ? r.role : null;
  if (!role) issues.push({ field: "role", code: "ROLE_INVALID" });
  const locale = USER_LOCALES.find((l) => l === r.locale);
  if (!locale) issues.push({ field: "locale", code: "LOCALE_INVALID" });
  if (issues.length > 0 || !role || !locale) return { ok: false, issues };
  const pin = typeof r.pin === "string" && r.pin !== "" ? r.pin : null;
  return { ok: true, value: { name, role, locale, active: r.active !== false, pin } };
}

/** Roles the actor may hand out when adding a person (the same rule as managing them). */
export function assignableRoles(actor: Role): Role[] {
  return (["STAFF", "MANAGER", "OWNER"] as const).filter((r) => canManage(actor, r));
}

/** True when moving between these roles changes the PIN length (STAFF 4, MANAGER/OWNER 6). */
export function pinLengthChanges(from: Role, to: Role): boolean {
  return pinLengthFor(from) !== pinLengthFor(to);
}
