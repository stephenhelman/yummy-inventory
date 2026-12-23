import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { PRODUCT_INCLUDE, loadFormOptions, toFormState, type ProductRow } from "@/lib/admin/products";
import { ProductEditor } from "@/components/admin/ProductEditor";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("products.editTitle") };
}

export default async function EditProductPage({ params }: { params: Promise<{ productId: string }> }) {
  const user = await requireUser("MANAGER");
  const { productId } = await params;
  const product = (await db.product.findFirst({
    where: { id: productId, storeId: user.storeId },
    include: PRODUCT_INCLUDE,
  })) as ProductRow | null;
  if (!product) notFound();
  const options = await loadFormOptions(db, user.storeId, {
    locationId: product.locationId,
    supplierIds: product.suppliers.map((s) => s.supplierId),
  });
  return (
    <ProductEditor
      key={`${product.id}-${product.updatedAt.toISOString()}`}
      mode="edit"
      productId={product.id}
      version={product.updatedAt.toISOString()}
      initial={toFormState(product)}
      options={options}
      needsReview={product.needsReview}
    />
  );
}
