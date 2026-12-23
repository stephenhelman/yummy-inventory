import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { locationToForm } from "@/lib/admin/places";
import { PlaceEditor } from "@/components/admin/PlaceEditor";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("places.location.editTitle") };
}

export default async function EditLocationPage({ params }: { params: Promise<{ locationId: string }> }) {
  const user = await requireUser("MANAGER");
  const { locationId } = await params;
  const row = await db.location.findFirst({ where: { id: locationId, storeId: user.storeId } });
  if (!row) notFound();
  return (
    <PlaceEditor
      key={`${row.id}-${row.updatedAt.toISOString()}`}
      kind="location"
      mode="edit"
      id={row.id}
      version={row.updatedAt.toISOString()}
      initial={locationToForm(row)}
    />
  );
}
