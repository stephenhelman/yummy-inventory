import type { Role } from "@/generated/prisma/client";

/** The admin hub. Each task of Sprint 4 flips `enabled` for the screens it ships. */
export interface AdminSection {
  href: string;
  key: "review" | "products" | "locations" | "suppliers" | "users";
  minRole: Role;
  enabled: boolean;
}

export const ADMIN_SECTIONS: AdminSection[] = [
  { href: "/admin/review", key: "review", minRole: "MANAGER", enabled: false },
  { href: "/admin/products", key: "products", minRole: "MANAGER", enabled: false },
  { href: "/admin/locations", key: "locations", minRole: "MANAGER", enabled: false },
  { href: "/admin/suppliers", key: "suppliers", minRole: "MANAGER", enabled: false },
  { href: "/admin/users", key: "users", minRole: "MANAGER", enabled: false },
];
