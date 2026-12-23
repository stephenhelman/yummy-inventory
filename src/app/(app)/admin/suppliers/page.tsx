import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { loadSupplierList } from "@/lib/admin/places";
import styles from "@/components/admin/products.module.css";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("places.supplier.metaTitle") };
}

export default async function SuppliersPage() {
  const user = await requireUser("MANAGER");
  const t = await getTranslations("admin");
  const items = await loadSupplierList(db, user.storeId);
  return (
    <div className={styles.page}>
      <header className={styles.head}>
        <h1 className={styles.title}>{t("places.supplier.title")}</h1>
        <Link href="/admin" className={styles.back}>
          {t("products.toAdmin")}
        </Link>
      </header>
      <div className={styles.list}>
        <div className={styles.tools} style={{ gridTemplateColumns: "1fr" }}>
          <Link href="/admin/suppliers/new" className={styles.add}>
            {t("places.supplier.add")}
          </Link>
        </div>
        <ul className={styles.rows} style={{ background: "#fff", border: "2px solid #ead9c8", borderRadius: "var(--radius)", overflow: "hidden" }}>
          {items.map((s, i) => (
            <li key={s.id} className={`${styles.row} ${s.active ? "" : styles.rowOff}`} style={{ gridTemplateColumns: "1fr", ...(i === 0 ? { borderTop: 0 } : {}) }}>
              <Link href={`/admin/suppliers/${s.id}`} className={styles.rowMain}>
                <span className={styles.rowName}>{s.name}</span>
                <span className={styles.rowMeta}>
                  {t(`places.supplier.kindOption.${s.kind}.title`)} · {t("places.supplier.primaryCount", { count: s.primaryProducts })}
                  {s.alternateProducts > 0 ? ` · ${t("places.supplier.alternateCount", { count: s.alternateProducts })}` : ""}
                  {!s.active && <span className={styles.chipOff}>{t("products.inactive")}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
