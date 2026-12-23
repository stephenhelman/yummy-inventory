import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { reasonSentences } from "@/lib/admin/reasons";
import {
  PRODUCT_INCLUDE,
  loadFormOptions,
  loadReviewOrder,
  reviewPosition,
  toFormState,
  type ProductRow,
} from "@/lib/admin/products";
import { ReviewScreen } from "@/components/admin/ReviewScreen";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("review.metaTitle") };
}

export default async function ReviewProductPage({ params }: { params: Promise<{ productId: string }> }) {
  const user = await requireUser("MANAGER");
  const { productId } = await params;

  const product = (await db.product.findFirst({
    where: { id: productId, storeId: user.storeId },
    include: PRODUCT_INCLUDE,
  })) as ProductRow | null;
  if (!product) notFound();

  const [order, options] = await Promise.all([
    loadReviewOrder(db, user.storeId),
    loadFormOptions(db, user.storeId, { locationId: product.locationId, supplierIds: product.suppliers.map((s) => s.supplierId) }),
  ]);
  const pos = reviewPosition(order, product.id);
  const locationName = options.locations.find((l) => l.id === product.locationId)?.name ?? "";

  const par = product.par ? product.par.toString() : null;
  const reasons = reasonSentences({ reasons: product.reviewReasons, notes: product.notes, par, orderUnit: product.orderUnit });

  return (
    <ReviewScreen
      // A new key per product and per saved version, so a reload after a conflict starts from the fresh data.
      key={`${product.id}-${product.updatedAt.toISOString()}`}
      productId={product.id}
      version={product.updatedAt.toISOString()}
      initial={toFormState(product)}
      options={options}
      reasons={reasons}
      needsReview={product.needsReview}
      progress={{
        left: pos?.left ?? 0,
        locationName,
        position: (pos?.index ?? 0) + 1,
        total: pos?.total ?? 0,
        prevId: pos?.prevId ?? null,
        nextId: pos?.nextId ?? null,
      }}
    />
  );
}
