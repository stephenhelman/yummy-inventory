import type { Prisma as PrismaNs, PrismaClient } from "@/generated/prisma/client";
import { writeAudit, type DbClient } from "@/lib/auth/audit";
import { Prisma } from "@/generated/prisma/browser";
import { ActionError, ConflictError, assertUpdated, parseVersion, type AdminContext } from "./core";
import type { ProductFormState } from "./form-state";
import { resolvePar, targetFromPar } from "./par";
import { parseProductInput, reviewIssues, suggestOrderType, type Issue } from "./product-rules";

// Server side of the product form and of review mode. Everything takes the database client as an argument
// so scripts can run it (scripts/check-admin.ts) and so it can run inside a transaction.

const Dec = Prisma.Decimal;
type D = InstanceType<typeof Dec>;
/** A Decimal from the database (a different copy of the class than the browser one) as one of ours. */
const toD = (v: { toString(): string } | null | undefined): D | null => (v === null || v === undefined ? null : new Dec(v.toString()));
const plain = (v: D | null): string | null => (v === null ? null : v.toDecimalPlaces(3).toString());

// ---------- reading ----------

export interface ProductRow {
  id: string;
  name: string;
  nameEs: string | null;
  locationId: string;
  sortOrder: number;
  orderUnit: string | null;
  countUnit: string | null;
  packSize: { toString(): string } | null;
  par: { toString(): string } | null;
  cadence: string;
  orderType: string;
  notes: string | null;
  needsReview: boolean;
  reviewReasons: string[];
  active: boolean;
  updatedAt: Date;
  suppliers: { supplierId: string; isPrimary: boolean }[];
}

/**
 * The form's starting state for a product. The target is par / packSize at full precision (see par.ts), and an
 * untouched imported product (still flagged, nothing entered yet) starts on the suggested order type.
 */
export function toFormState(row: ProductRow): ProductFormState {
  const packSize = toD(row.packSize);
  const target = targetFromPar(toD(row.par), packSize);
  const pristineImport = row.needsReview && row.orderType === "TRACK_ONLY" && !row.countUnit && !row.packSize;
  const orderType = pristineImport ? suggestOrderType({ target, reasons: row.reviewReasons }) : row.orderType;
  const primary = row.suppliers.find((s) => s.isPrimary);
  return {
    name: row.name,
    nameEs: row.nameEs ?? "",
    locationId: row.locationId,
    orderUnit: row.orderUnit ?? "",
    countUnit: row.countUnit ?? "",
    packSize: packSize ? packSize.toString() : "",
    target: target ? target.toString() : "",
    cadence: row.cadence,
    orderType,
    primarySupplierId: primary?.supplierId ?? "",
    alternateSupplierIds: row.suppliers.filter((s) => !s.isPrimary).map((s) => s.supplierId).sort(),
    notes: row.notes ?? "",
    active: row.active,
  };
}

export const PRODUCT_INCLUDE = { suppliers: { select: { supplierId: true, isPrimary: true } } } as const;

export interface FormOptions {
  locations: { id: string; name: string; active: boolean }[];
  suppliers: { id: string; name: string; active: boolean }[];
  orderUnits: string[];
  countUnits: string[];
}

/** Choices for the form: active locations and suppliers (plus any the product already uses) and the units already in use. */
export async function loadFormOptions(
  client: DbClient,
  storeId: string,
  keep: { locationId?: string; supplierIds?: string[] } = {},
): Promise<FormOptions> {
  const [locations, suppliers, products] = await Promise.all([
    client.location.findMany({
      where: { storeId, OR: [{ active: true }, ...(keep.locationId ? [{ id: keep.locationId }] : [])] },
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true, active: true },
    }),
    client.supplier.findMany({
      where: { storeId, OR: [{ active: true }, ...(keep.supplierIds?.length ? [{ id: { in: keep.supplierIds } }] : [])] },
      orderBy: { name: "asc" },
      select: { id: true, name: true, active: true },
    }),
    client.product.findMany({ where: { storeId }, select: { orderUnit: true, countUnit: true } }),
  ]);
  const top = (values: (string | null)[]) => {
    const counts = new Map<string, number>();
    for (const v of values) if (v) counts.set(v.toLowerCase(), (counts.get(v.toLowerCase()) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12).map(([k]) => k);
  };
  return {
    locations,
    suppliers,
    orderUnits: top(products.map((p) => p.orderUnit)),
    countUnits: top(products.map((p) => p.countUnit)),
  };
}

// ---------- review order ----------

export interface ReviewItem {
  id: string;
  needsReview: boolean;
  locationName: string;
}

/** Every active product in shop order: location sortOrder, then product sortOrder. */
export async function loadReviewOrder(client: DbClient, storeId: string): Promise<ReviewItem[]> {
  const rows = await client.product.findMany({
    where: { storeId, active: true },
    orderBy: [{ location: { sortOrder: "asc" } }, { sortOrder: "asc" }],
    select: { id: true, needsReview: true, location: { select: { name: true } } },
  });
  return rows.map((r) => ({ id: r.id, needsReview: r.needsReview, locationName: r.location.name }));
}

export interface ReviewPosition {
  index: number; // 0-based
  total: number;
  left: number; // products still flagged
  prevId: string | null;
  nextId: string | null;
}

export function reviewPosition(order: ReviewItem[], id: string): ReviewPosition | null {
  const index = order.findIndex((p) => p.id === id);
  if (index < 0) return null;
  return {
    index,
    total: order.length,
    left: order.filter((p) => p.needsReview).length,
    prevId: index > 0 ? order[index - 1].id : null,
    nextId: index < order.length - 1 ? order[index + 1].id : null,
  };
}

/** Where review resumes: the first flagged product, else the last product. */
export function resumeId(order: ReviewItem[]): string | null {
  if (order.length === 0) return null;
  return (order.find((p) => p.needsReview) ?? order[order.length - 1]).id;
}

// ---------- saving ----------

function snapshot(row: ProductRow) {
  const sup = [...row.suppliers].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.supplierId.localeCompare(b.supplierId));
  return {
    name: row.name,
    nameEs: row.nameEs,
    locationId: row.locationId,
    sortOrder: row.sortOrder,
    orderUnit: row.orderUnit,
    countUnit: row.countUnit,
    packSize: plain(toD(row.packSize)),
    par: plain(toD(row.par)),
    cadence: row.cadence,
    orderType: row.orderType,
    notes: row.notes,
    active: row.active,
    needsReview: row.needsReview,
    reviewReasons: row.reviewReasons,
    suppliers: sup.map((s) => ({ supplierId: s.supplierId, isPrimary: s.isPrimary })),
  };
}

/**
 * Close the gap in the old location and put the product at the end of the new one, keeping sortOrder dense (1..n).
 * Both Location rows are locked (in id order) so two moves cannot interleave. Raw SQL, so the neighbors'
 * updatedAt does not change (that would raise false edit conflicts for people editing them).
 */
export async function moveToLocation(
  tx: PrismaNs.TransactionClient,
  product: { id: string; locationId: string; sortOrder: number },
  newLocationId: string,
): Promise<number> {
  const [a, b] = [product.locationId, newLocationId].sort();
  await tx.$queryRaw`SELECT id FROM "Location" WHERE id IN (${a}, ${b}) ORDER BY id FOR UPDATE`;
  await tx.$executeRaw`UPDATE "Product" SET "sortOrder" = "sortOrder" - 1 WHERE "locationId" = ${product.locationId} AND "sortOrder" > ${product.sortOrder}`;
  const max = await tx.product.aggregate({ where: { locationId: newLocationId }, _max: { sortOrder: true } });
  return (max._max.sortOrder ?? 0) + 1;
}

export interface SaveArgs {
  productId: unknown;
  /** The updatedAt (ISO) the form loaded. */
  version: unknown;
  form: unknown;
  /** "Looks good": validate strictly, clear needsReview and reviewReasons. */
  clear: boolean;
}

export interface SaveResult {
  version: string;
  changed: boolean;
  /** The next product in shop order (null at the end). Useful after "Looks good". */
  nextId: string | null;
  left: number;
}

/**
 * Save the product form. LENIENT by default (types and ranges; the product stays in the review queue).
 * With `clear` it also applies the strict rules for the order type, clears needsReview and reviewReasons,
 * and writes `product.review.clear`; otherwise `product.update`. One transaction, one audit row with before
 * and after. Compare-and-set on updatedAt: if someone else saved first, nothing is written (CONFLICT).
 */
export async function saveProductChanges(ctx: AdminContext, args: SaveArgs): Promise<SaveResult> {
  const { actor } = ctx;
  if (typeof args.productId !== "string" || args.productId === "") throw new ActionError("NOT_FOUND");
  const productId = args.productId;
  const version = parseVersion(args.version);

  const parsed = parseProductInput(args.form);
  if (!parsed.ok) throw new ActionError("INVALID", undefined, parsed.issues);
  const input = parsed.value;
  if (args.clear) {
    const missing = reviewIssues(input);
    if (missing.length > 0) throw new ActionError("INVALID", undefined, missing);
  }

  const result = await ctx.db.$transaction(async (tx) => {
    const current = (await tx.product.findFirst({
      where: { id: productId, storeId: actor.storeId },
      include: PRODUCT_INCLUDE,
    })) as ProductRow | null;
    if (!current) throw new ActionError("NOT_FOUND");
    if (current.updatedAt.getTime() !== version.getTime()) throw new ConflictError();

    // The things it points at must exist in this store (and a new location must be active).
    const issues: Issue[] = [];
    if (input.locationId !== current.locationId) {
      const loc = await tx.location.findFirst({ where: { id: input.locationId, storeId: actor.storeId, active: true }, select: { id: true } });
      if (!loc) issues.push({ field: "locationId", code: "LOCATION_REQUIRED" });
    }
    const supplierIds = [...(input.primarySupplierId ? [input.primarySupplierId] : []), ...input.alternateSupplierIds];
    if (supplierIds.length > 0) {
      const found = await tx.supplier.count({ where: { id: { in: supplierIds }, storeId: actor.storeId } });
      if (found !== supplierIds.length) issues.push({ field: "primarySupplierId", code: "SUPPLIER_NOT_FOUND" });
    }
    const par = resolvePar(
      { par: toD(current.par), packSize: toD(current.packSize) },
      { target: input.target, packSize: input.packSize },
    );
    if (!par.ok) issues.push({ field: "target", code: par.code });
    if (issues.length > 0 || !par.ok) throw new ActionError("INVALID", undefined, issues);

    const before = snapshot(current);
    const moved = input.locationId !== current.locationId;
    const sortOrder = moved ? await moveToLocation(tx, current, input.locationId) : current.sortOrder;

    const nextSuppliers = [
      ...(input.primarySupplierId ? [{ supplierId: input.primarySupplierId, isPrimary: true }] : []),
      ...input.alternateSupplierIds.map((supplierId) => ({ supplierId, isPrimary: false })),
    ];
    const afterRow: ProductRow = {
      ...current,
      name: input.name,
      nameEs: input.nameEs,
      locationId: input.locationId,
      sortOrder,
      orderUnit: input.orderUnit,
      countUnit: input.countUnit,
      packSize: input.packSize,
      par: par.par,
      cadence: input.cadence,
      orderType: input.orderType,
      notes: input.notes,
      active: input.active,
      needsReview: args.clear ? false : current.needsReview,
      reviewReasons: args.clear ? [] : current.reviewReasons,
      suppliers: nextSuppliers,
    };
    const after = snapshot(afterRow);
    if (JSON.stringify(before) === JSON.stringify(after)) {
      return { version: current.updatedAt.toISOString(), changed: false };
    }

    const updated = await tx.product.updateMany({
      where: { id: productId, storeId: actor.storeId, updatedAt: version },
      data: {
        name: input.name,
        nameEs: input.nameEs,
        locationId: input.locationId,
        sortOrder,
        orderUnit: input.orderUnit,
        countUnit: input.countUnit,
        packSize: input.packSize === null ? null : input.packSize.toString(),
        par: par.par === null ? null : par.par.toString(),
        cadence: input.cadence,
        orderType: input.orderType,
        notes: input.notes,
        active: input.active,
        ...(args.clear ? { needsReview: false, reviewReasons: [] } : {}),
      },
    });
    assertUpdated(updated);

    if (JSON.stringify(before.suppliers) !== JSON.stringify(after.suppliers)) {
      await tx.productSupplier.deleteMany({ where: { productId } });
      if (nextSuppliers.length > 0) await tx.productSupplier.createMany({ data: nextSuppliers.map((s) => ({ ...s, productId })) });
    }

    await writeAudit(tx, {
      storeId: actor.storeId,
      userId: actor.id,
      action: args.clear ? "product.review.clear" : "product.update",
      entityType: "Product",
      entityId: productId,
      before,
      after,
    });

    const fresh = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { updatedAt: true } });
    return { version: fresh.updatedAt.toISOString(), changed: true };
  });

  const order = await loadReviewOrder(ctx.db, actor.storeId);
  const pos = reviewPosition(order, productId);
  return { ...result, nextId: pos?.nextId ?? null, left: order.filter((p) => p.needsReview).length };
}

/** Database client type accepted by the readers above (the real client or a transaction). */
export type { DbClient, PrismaClient };
