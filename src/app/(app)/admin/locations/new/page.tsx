import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth/guard";
import { PlaceEditor } from "@/components/admin/PlaceEditor";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("places.location.newTitle") };
}

export default async function NewLocationPage() {
  await requireUser("MANAGER");
  return <PlaceEditor kind="location" mode="create" initial={{ name: "", nameEs: "", active: true }} />;
}
