import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { loadLocationList } from "@/lib/admin/places";
import { LocationList } from "@/components/admin/LocationList";
import styles from "@/components/admin/products.module.css";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("places.location.metaTitle") };
}

export default async function LocationsPage() {
  const user = await requireUser("MANAGER");
  const t = await getTranslations("admin");
  const items = await loadLocationList(db, user.storeId);
  return (
    <div className={styles.page}>
      <header className={styles.head}>
        <h1 className={styles.title}>{t("places.location.title")}</h1>
        <Link href="/admin" className={styles.back}>
          {t("products.toAdmin")}
        </Link>
      </header>
      <LocationList items={items} />
    </div>
  );
}
