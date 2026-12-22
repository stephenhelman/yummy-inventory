import type { Role } from "@/generated/prisma/client";

export const ROLES = ["STAFF", "MANAGER", "OWNER"] as const satisfies readonly Role[];

const RANK: Record<Role, number> = { STAFF: 1, MANAGER: 2, OWNER: 3 };

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function roleRank(role: Role): number {
  return RANK[role];
}

/** True when `actual` is at least `min`. */
export function hasRole(actual: Role, min: Role): boolean {
  return RANK[actual] >= RANK[min];
}

/** The person performing an admin action. */
export interface AuthActor {
  id: string;
  storeId: string;
  role: Role;
}

/** MANAGER may manage STAFF only. OWNER may manage anyone. STAFF manage nobody. */
export function canManage(actor: Role, target: Role): boolean {
  if (actor === "OWNER") return true;
  if (actor === "MANAGER") return target === "STAFF";
  return false;
}

export class ForbiddenError extends Error {}

/**
 * Role-aware navigation. Later sprints flip `enabled` as their screens ship;
 * only enabled items the user's role allows are rendered.
 */
export interface NavItem {
  href: string;
  labelKey: string; // key under the "nav" namespace in messages/*.json
  minRole: Role;
  enabled: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/", labelKey: "home", minRole: "STAFF", enabled: true },
  { href: "/count", labelKey: "count", minRole: "STAFF", enabled: false }, // Sprint 5
  { href: "/admin", labelKey: "admin", minRole: "MANAGER", enabled: false }, // Sprint 4
  { href: "/logs", labelKey: "logs", minRole: "MANAGER", enabled: false }, // Sprint 9
  { href: "/settings", labelKey: "settings", minRole: "OWNER", enabled: false }, // Sprint 4
];

export function visibleNav(role: Role): NavItem[] {
  return NAV_ITEMS.filter((item) => item.enabled && hasRole(role, item.minRole));
}
