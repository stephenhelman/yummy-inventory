import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth/guard";
import { PlaceEditor } from "@/components/admin/PlaceEditor";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("places.supplier.newTitle") };
}

export default async function NewSupplierPage() {
  await requireUser("MANAGER");
  return <PlaceEditor kind="supplier" mode="create" initial={{ name: "", kind: "IN_STORE", notes: "", active: true }} />;
}
