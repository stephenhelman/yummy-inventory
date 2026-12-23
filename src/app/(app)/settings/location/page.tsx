import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { geoToForm, loadStoreSettings } from "@/lib/admin/settings";
import { GeoForm } from "@/components/admin/GeoForm";
import review from "@/components/admin/review.module.css";

export async function generateMetadata() {
  const t = await getTranslations("settings");
  return { title: t("location.title") };
}

export default async function LocationSettingsPage() {
  const user = await requireUser("OWNER");
  const t = await getTranslations("settings");
  const store = await loadStoreSettings(db, user.storeId);
  return (
    <div className={review.screen}>
      <header className={review.top}>
        <Link href="/settings" className={review.close}>
          {t("back")}
        </Link>
        <h1 className={review.title}>{t("location.title")}</h1>
      </header>
      <GeoForm key={store.version} version={store.version} initial={geoToForm(store)} />
    </div>
  );
}
