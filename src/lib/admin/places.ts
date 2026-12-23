import { writeAudit, type DbClient } from "@/lib/auth/audit";
import { ActionError, assertUpdated, parseVersion, type AdminContext } from "./core";
import {
  parseLocationInput,
  parseSupplierInput,
  uniqueSlug,
  type LocationFormState,
  type SupplierFormState,
} from "./place-rules";
import type { Issue } from "./product-rules";

// Locations and suppliers: list, add, edit, deactivate (and reorder, for locations). Everything takes the database
// client as an argument so scripts can run it. Edits compare `updatedAt` (CONFLICT when someone saved first).
// Nothing is ever deleted: a place or supplier that is no longer used is switched off.

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// ---------- locations ----------

export interface LocationRow {
  id: string;
  name: string;
  nameEs: string | null;
  slug: string;
  sortOrder: number;
  active: boolean;
  updatedAt: Date;
}

export interface LocationListItem {
  id: string;
  name: string;
  active: boolean;
  products: number;
  activeProducts: number;
}

export function locationToForm(row: Pick<LocationRow, "name" | "nameEs" | "active">): LocationFormState {
  return { name: row.name, nameEs: row.nameEs ?? "", active: row.active };
}

const locSnapshot = (r: Pick<LocationRow, "name" | "nameEs" | "slug" | "sortOrder" | "active">) => ({
  name: r.name,
  nameEs: r.nameEs,
  slug: r.slug,
  sortOrder: r.sortOrder,
  active: r.active,
});

/** Every location in shop order (inactive too) with how many products it holds. */
export async function loadLocationList(client: DbClient, storeId: string): Promise<LocationListItem[]> {
  const rows = await client.location.findMany({
    where: { storeId },
    orderBy: { sortOrder: "asc" },
    select: { id: true, name: true, active: true, products: { select: { active: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    active: r.active,
    products: r.products.length,
    activeProducts: r.products.filter((p) => p.active).length,
  }));
}

/** Lock the store row: location adds and reorders are rare, so one lock serialises them safely. */
async function lockStore(tx: { $queryRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> }, storeId: string) {
  await tx.$queryRaw`SELECT id FROM "Store" WHERE id = ${storeId} FOR UPDATE`;
}

export async function createLocationRecord(ctx: AdminContext, args: { form: unknown }): Promise<{ id: string; version: string }> {
  const { actor } = ctx;
  const parsed = parseLocationInput(args.form);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const input = parsed.value;

  return ctx.db.$transaction(async (tx) => {
    await lockStore(tx, actor.storeId);
    const existing = await tx.location.findMany({ where: { storeId: actor.storeId }, select: { name: true, slug: true, sortOrder: true } });
    if (existing.some((l) => sameName(l.name, input.name))) throw new ActionError("INVALID", undefined, [{ field: "name", code: "NAME_TAKEN" }]);
    const created = await tx.location.create({
      data: {
        storeId: actor.storeId,
        name: input.name,
        nameEs: input.nameEs,
        slug: uniqueSlug(input.name, existing.map((l) => l.slug)),
        sortOrder: Math.max(0, ...existing.map((l) => l.sortOrder)) + 1,
        active: input.active,
      },
    });
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: "location.create",
      entityType: "Location",
      entityId: created.id,
      after: locSnapshot(created),
    });
    return { id: created.id, version: created.updatedAt.toISOString() };
  });
}

export async function updateLocationRecord(
  ctx: AdminContext,
  args: { locationId: unknown; version: unknown; form: unknown },
): Promise<{ version: string; changed: boolean }> {
  const { actor } = ctx;
  if (typeof args.locationId !== "string" || args.locationId === "") throw new ActionError("NOT_FOUND");
  const id = args.locationId;
  const version = parseVersion(args.version);
  const parsed = parseLocationInput(args.form);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const input = parsed.value;

  return ctx.db.$transaction(async (tx) => {
    const current = await tx.location.findFirst({ where: { id, storeId: actor.storeId } });
    if (!current) throw new ActionError("NOT_FOUND");
    if (current.updatedAt.getTime() !== version.getTime()) throw new ActionError("CONFLICT", "This was changed by someone else.");

    const issues: Issue[] = [];
    if (!sameName(current.name, input.name)) {
      const others = await tx.location.findMany({ where: { storeId: actor.storeId, id: { not: id } }, select: { name: true } });
      if (others.some((l) => sameName(l.name, input.name))) issues.push({ field: "name", code: "NAME_TAKEN" });
    }
    // Counts happen per location: do not switch one off while products in it are still counted.
    if (current.active && !input.active) {
      const inUse = await tx.product.count({ where: { locationId: id, active: true } });
      if (inUse > 0) issues.push({ field: "active", code: "LOCATION_HAS_PRODUCTS" });
    }
    if (issues.length > 0) throw new ActionError("INVALID", undefined, issues);

    const before = locSnapshot(current);
    const after = locSnapshot({ ...current, name: input.name, nameEs: input.nameEs, active: input.active });
    if (JSON.stringify(before) === JSON.stringify(after)) return { version: current.updatedAt.toISOString(), changed: false };

    // The slug never changes on a rename, so links and QR targets stay valid.
    assertUpdated(
      await tx.location.updateMany({
        where: { id, storeId: actor.storeId, updatedAt: version },
        data: { name: input.name, nameEs: input.nameEs, active: input.active },
      }),
    );
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: current.active && !input.active ? "location.deactivate" : "location.update",
      entityType: "Location",
      entityId: id,
      before,
      after,
    });
    const fresh = await tx.location.findUniqueOrThrow({ where: { id }, select: { updatedAt: true } });
    return { version: fresh.updatedAt.toISOString(), changed: true };
  });
}

/** Swap a location with its neighbour in shop order (inactive ones keep their place). One statement under the store lock. */
export async function moveLocationRecord(ctx: AdminContext, args: { locationId: unknown; direction: unknown }): Promise<{ moved: boolean }> {
  const { actor } = ctx;
  if (typeof args.locationId !== "string" || args.locationId === "") throw new ActionError("NOT_FOUND");
  if (args.direction !== "up" && args.direction !== "down") throw new ActionError("INVALID");
  const direction = args.direction;
  const locationId = args.locationId;

  return ctx.db.$transaction(async (tx) => {
    await lockStore(tx, actor.storeId);
    const me = await tx.location.findFirst({ where: { id: locationId, storeId: actor.storeId }, select: { id: true, sortOrder: true } });
    if (!me) throw new ActionError("NOT_FOUND");
    const neighbour = await tx.location.findFirst({
      where: { storeId: actor.storeId, sortOrder: direction === "up" ? { lt: me.sortOrder } : { gt: me.sortOrder } },
      orderBy: { sortOrder: direction === "up" ? "desc" : "asc" },
      select: { id: true, sortOrder: true },
    });
    if (!neighbour) return { moved: false };
    await tx.$executeRaw`
      UPDATE "Location"
      SET "sortOrder" = CASE WHEN id = ${me.id} THEN ${neighbour.sortOrder}::int ELSE ${me.sortOrder}::int END
      WHERE id IN (${me.id}, ${neighbour.id})`;
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: "location.reorder",
      entityType: "Location",
      entityId: me.id,
      before: { sortOrder: me.sortOrder, swappedWith: neighbour.id },
      after: { sortOrder: neighbour.sortOrder, swappedWith: neighbour.id },
    });
    return { moved: true };
  });
}

// ---------- suppliers ----------

export interface SupplierRow {
  id: string;
  name: string;
  kind: string;
  notes: string | null;
  active: boolean;
  updatedAt: Date;
}

export interface SupplierListItem {
  id: string;
  name: string;
  kind: string;
  active: boolean;
  /** Active products that buy primarily from this supplier. */
  primaryProducts: number;
  /** Active products that list it as an alternate. */
  alternateProducts: number;
}

export function supplierToForm(row: Pick<SupplierRow, "name" | "kind" | "notes" | "active">): SupplierFormState {
  return { name: row.name, kind: row.kind, notes: row.notes ?? "", active: row.active };
}

const supSnapshot = (r: Pick<SupplierRow, "name" | "kind" | "notes" | "active">) => ({ name: r.name, kind: r.kind, notes: r.notes, active: r.active });

export async function loadSupplierList(client: DbClient, storeId: string): Promise<SupplierListItem[]> {
  const rows = await client.supplier.findMany({
    where: { storeId },
    orderBy: { name: "asc" },
    select: { id: true, name: true, kind: true, active: true, products: { select: { isPrimary: true, product: { select: { active: true } } } } },
  });
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      active: r.active,
      primaryProducts: r.products.filter((p) => p.isPrimary && p.product.active).length,
      alternateProducts: r.products.filter((p) => !p.isPrimary && p.product.active).length,
    }))
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
}

export async function createSupplierRecord(ctx: AdminContext, args: { form: unknown }): Promise<{ id: string; version: string }> {
  const { actor } = ctx;
  const parsed = parseSupplierInput(args.form);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const input = parsed.value;

  return ctx.db.$transaction(async (tx) => {
    await lockStore(tx, actor.storeId);
    const existing = await tx.supplier.findMany({ where: { storeId: actor.storeId }, select: { name: true } });
    if (existing.some((s) => sameName(s.name, input.name))) throw new ActionError("INVALID", undefined, [{ field: "name", code: "NAME_TAKEN" }]);
    const created = await tx.supplier.create({
      data: { storeId: actor.storeId, name: input.name, kind: input.kind, notes: input.notes, active: input.active },
    });
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: "supplier.create",
      entityType: "Supplier",
      entityId: created.id,
      after: supSnapshot(created),
    });
    return { id: created.id, version: created.updatedAt.toISOString() };
  });
}

export async function updateSupplierRecord(
  ctx: AdminContext,
  args: { supplierId: unknown; version: unknown; form: unknown },
): Promise<{ version: string; changed: boolean }> {
  const { actor } = ctx;
  if (typeof args.supplierId !== "string" || args.supplierId === "") throw new ActionError("NOT_FOUND");
  const id = args.supplierId;
  const version = parseVersion(args.version);
  const parsed = parseSupplierInput(args.form);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const input = parsed.value;

  return ctx.db.$transaction(async (tx) => {
    await lockStore(tx, actor.storeId);
    const current = await tx.supplier.findFirst({ where: { id, storeId: actor.storeId } });
    if (!current) throw new ActionError("NOT_FOUND");
    if (current.updatedAt.getTime() !== version.getTime()) throw new ActionError("CONFLICT", "This was changed by someone else.");

    const issues: Issue[] = [];
    if (!sameName(current.name, input.name)) {
      const others = await tx.supplier.findMany({ where: { storeId: actor.storeId, id: { not: id } }, select: { name: true } });
      if (others.some((s) => sameName(s.name, input.name))) issues.push({ field: "name", code: "NAME_TAKEN" });
    }
    // The order email groups by primary supplier, so one that active products still buy from must stay on.
    if (current.active && !input.active) {
      const inUse = await tx.productSupplier.count({ where: { supplierId: id, isPrimary: true, product: { active: true } } });
      if (inUse > 0) issues.push({ field: "active", code: "SUPPLIER_IN_USE" });
    }
    if (issues.length > 0) throw new ActionError("INVALID", undefined, issues);

    const before = supSnapshot(current);
    const after = supSnapshot({ ...current, name: input.name, kind: input.kind, notes: input.notes, active: input.active });
    if (JSON.stringify(before) === JSON.stringify(after)) return { version: current.updatedAt.toISOString(), changed: false };

    assertUpdated(
      await tx.supplier.updateMany({
        where: { id, storeId: actor.storeId, updatedAt: version },
        data: { name: input.name, kind: input.kind, notes: input.notes, active: input.active },
      }),
    );
    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: current.active && !input.active ? "supplier.deactivate" : "supplier.update",
      entityType: "Supplier",
      entityId: id,
      before,
      after,
    });
    const fresh = await tx.supplier.findUniqueOrThrow({ where: { id }, select: { updatedAt: true } });
    return { version: fresh.updatedAt.toISOString(), changed: true };
  });
}
