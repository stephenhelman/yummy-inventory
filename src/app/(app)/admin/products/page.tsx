import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { loadProductList } from "@/lib/admin/products";
import { ProductList } from "@/components/admin/ProductList";
import styles from "@/components/admin/products.module.css";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("products.metaTitle") };
}

export default async function ProductsPage() {
  const user = await requireUser("MANAGER");
  const t = await getTranslations("admin");
  const groups = await loadProductList(db, user.storeId);
  return (
    <div className={styles.page}>
      <header className={styles.head}>
        <h1 className={styles.title}>{t("products.title")}</h1>
        <Link href="/admin" className={styles.back}>
          {t("products.toAdmin")}
        </Link>
      </header>
      <ProductList groups={groups} />
    </div>
  );
}
