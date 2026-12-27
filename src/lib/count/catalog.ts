// What the count screen is given. Built on the server, so anything a person may not see is never sent.
import type { Role } from "@/generated/prisma/client";
import type { DbClient } from "@/lib/auth/audit";
import { hasRole } from "@/lib/auth/roles";
import { COUNTABLE_WHERE, UNCOUNTABLE_WHERE } from "./rules";

export interface CountProduct {
  id: string;
  name: string;
  nameEs: string | null;
  countUnit: string;
  orderUnit: string | null;
  packSize: string | null;
  /** In count units. The key is ABSENT for STAFF unless the store shows par to staff. */
  par?: string;
}

export interface CountLocation {
  id: string;
  name: string;
  nameEs: string | null;
  products: CountProduct[];
}

export interface CountCatalog {
  /** Shop order; only locations with something to count. */
  locations: CountLocation[];
  /** "N items can't be counted yet". Managers and the Owner only; 0 for STAFF. */
  uncountable: number;
}

interface ProductColumns {
  id: string;
  name: string;
  nameEs: string | null;
  countUnit: string | null;
  orderUnit: string | null;
  packSize: { toString(): string } | null;
  par: { toString(): string } | null;
}

/** One product as the phone sees it. Without `showPar` the par key is not there at all. */
export function toCountProduct(p: ProductColumns, showPar: boolean): CountProduct {
  return {
    id: p.id,
    name: p.name,
    nameEs: p.nameEs,
    countUnit: p.countUnit ?? "",
    orderUnit: p.orderUnit,
    packSize: p.packSize === null ? null : p.packSize.toString(),
    ...(showPar && p.par !== null ? { par: p.par.toString() } : {}),
  };
}

export async function loadCountCatalog(client: DbClient, user: { storeId: string; role: Role }): Promise<CountCatalog> {
  const leader = hasRole(user.role, "MANAGER");
  const [store, locations, uncountable] = await Promise.all([
    client.store.findUniqueOrThrow({ where: { id: user.storeId }, select: { showParToStaff: true } }),
    client.location.findMany({
      where: { storeId: user.storeId, active: true },
      orderBy: { sortOrder: "asc" },
      select: {
        id: true,
        name: true,
        nameEs: true,
        products: {
          where: { active: COUNTABLE_WHERE.active, countUnit: COUNTABLE_WHERE.countUnit },
          orderBy: { sortOrder: "asc" },
          select: { id: true, name: true, nameEs: true, countUnit: true, orderUnit: true, packSize: true, par: true },
        },
      },
    }),
    leader ? client.product.count({ where: { ...UNCOUNTABLE_WHERE, storeId: user.storeId } }) : 0,
  ]);
  const showPar = leader || store.showParToStaff;
  return {
    uncountable,
    locations: locations
      .filter((l) => l.products.length > 0)
      .map((l) => ({
        id: l.id,
        name: l.name,
        nameEs: l.nameEs,
        products: l.products.map((p) => toCountProduct(p, showPar)),
      })),
  };
}
