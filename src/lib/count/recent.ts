// "My recent counts": the person's own entries from today and the two store days before, with each
// correction chain folded into one item. Built on the server; par follows the same rule as the count screen.
import type { Role } from "@/generated/prisma/client";
import type { DbClient } from "@/lib/auth/audit";
import { hasRole } from "@/lib/auth/roles";
import { formatStore } from "@/lib/time";
import { toCountProduct, type CountProduct } from "./catalog";
import { isCountable, recentCutoff } from "./rules";

export interface RecentValue {
  id: string;
  /** Count units. Null when "can't count". */
  quantity: string | null;
  notCounted: boolean;
  /** The unit and pack size this value was counted in. */
  countUnit: string;
  packSize: string | null;
  /** When the server got it: for a correction, when it was made. */
  receivedAt: string;
}

export interface RecentItem {
  latest: RecentValue;
  /** Replaced values, newest first. */
  earlier: RecentValue[];
  countedAt: string;
  product: CountProduct;
  /** False when the product can no longer be counted, so it cannot be corrected. */
  countable: boolean;
}

export interface RecentDay {
  day: string; // yyyy-MM-dd in store time
  locations: { id: string; name: string; nameEs: string | null; items: RecentItem[] }[];
}

export async function loadRecentCounts(
  client: DbClient,
  user: { id: string; storeId: string; role: Role },
  now: Date = new Date(),
): Promise<RecentDay[]> {
  const [store, rows] = await Promise.all([
    client.store.findUniqueOrThrow({ where: { id: user.storeId }, select: { showParToStaff: true } }),
    client.countEntry.findMany({
      where: { userId: user.id, storeId: user.storeId, countedAt: { gte: recentCutoff(now) } },
      include: { product: { include: { location: true } } },
    }),
  ]);
  const showPar = hasRole(user.role, "MANAGER") || store.showParToStaff;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const replaced = new Set(rows.flatMap((r) => r.supersedesId ?? []));
  const value = (r: (typeof rows)[number]): RecentValue => {
    // Only an entry saved before snapshots has no unit. A null pack size beside a unit means there was no pack.
    const unit = r.countUnit === null ? r.product : r;
    return {
      id: r.id,
      quantity: r.quantity === null ? null : r.quantity.toString(),
      notCounted: r.notCounted,
      countUnit: unit.countUnit ?? "",
      packSize: unit.packSize?.toString() ?? null,
      receivedAt: r.receivedAt.toISOString(),
    };
  };

  // Newest day first, then shop order; the same product counted twice in a day lists the later one first.
  const heads = rows
    .filter((r) => !replaced.has(r.id))
    .sort(
      (a, b) =>
        formatStore(b.countedAt, "yyyy-MM-dd").localeCompare(formatStore(a.countedAt, "yyyy-MM-dd")) ||
        a.product.location.sortOrder - b.product.location.sortOrder ||
        a.product.sortOrder - b.product.sortOrder ||
        b.countedAt.getTime() - a.countedAt.getTime(),
    );

  const days: RecentDay[] = [];
  for (const head of heads) {
    const earlier: RecentValue[] = [];
    for (let id = head.supersedesId; id; ) {
      const previous = byId.get(id);
      if (!previous) break;
      earlier.push(value(previous));
      id = previous.supersedesId;
    }
    const dayKey = formatStore(head.countedAt, "yyyy-MM-dd");
    let day = days.at(-1);
    if (day?.day !== dayKey) days.push((day = { day: dayKey, locations: [] }));
    const at = head.product.location;
    let location = day.locations.at(-1);
    if (location?.id !== at.id) day.locations.push((location = { id: at.id, name: at.name, nameEs: at.nameEs, items: [] }));
    location.items.push({
      latest: value(head),
      earlier,
      countedAt: head.countedAt.toISOString(),
      product: toCountProduct(head.product, showPar),
      countable: isCountable(head.product),
    });
  }
  return days;
}
