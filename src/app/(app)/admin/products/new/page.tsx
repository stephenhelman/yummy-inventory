import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { blankFormState, loadFormOptions } from "@/lib/admin/products";
import { ProductEditor } from "@/components/admin/ProductEditor";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("products.newTitle") };
}

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ location?: string }> }) {
  const user = await requireUser("MANAGER");
  const { location } = await searchParams;
  const options = await loadFormOptions(db, user.storeId);
  const first = options.locations.find((l) => l.id === location) ?? options.locations[0];
  return <ProductEditor mode="create" initial={blankFormState(first?.id ?? "")} options={options} />;
}
