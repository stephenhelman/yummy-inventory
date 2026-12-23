import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { supplierToForm } from "@/lib/admin/places";
import { PlaceEditor } from "@/components/admin/PlaceEditor";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("places.supplier.editTitle") };
}

export default async function EditSupplierPage({ params }: { params: Promise<{ supplierId: string }> }) {
  const user = await requireUser("MANAGER");
  const { supplierId } = await params;
  const row = await db.supplier.findFirst({ where: { id: supplierId, storeId: user.storeId } });
  if (!row) notFound();
  return (
    <PlaceEditor
      key={`${row.id}-${row.updatedAt.toISOString()}`}
      kind="supplier"
      mode="edit"
      id={row.id}
      version={row.updatedAt.toISOString()}
      initial={supplierToForm(row)}
    />
  );
}
