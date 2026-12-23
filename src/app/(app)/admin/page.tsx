import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { hasRole } from "@/lib/auth/roles";
import { ADMIN_SECTIONS } from "@/lib/admin/sections";
import styles from "./admin.module.css";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("title") };
}

export default async function AdminHubPage() {
  const user = await requireUser("MANAGER");
  const t = await getTranslations("admin");
  const left = await db.product.count({ where: { storeId: user.storeId, active: true, needsReview: true } });
  const sections = ADMIN_SECTIONS.filter((s) => hasRole(user.role, s.minRole));

  return (
    <div className={styles.page}>
      <h1 className={styles.title}>{t("title")}</h1>
      <ul className={styles.cards}>
        {sections.map((s) => {
          const body = (
            <>
              <span className={styles.cardTitle}>{t(`hub.${s.key}.title`)}</span>
              <span className={styles.cardText}>{t(`hub.${s.key}.text`)}</span>
              {s.key === "review" && (
                <span className={left > 0 ? styles.badge : styles.badgeDone}>
                  {left > 0 ? t("hub.review.left", { count: left }) : t("hub.review.done")}
                </span>
              )}
              {!s.enabled && <span className={styles.soon}>{t("hub.soon")}</span>}
            </>
          );
          return (
            <li key={s.key}>
              {s.enabled ? (
                <Link href={s.href} className={styles.card}>
                  {body}
                </Link>
              ) : (
                <div className={`${styles.card} ${styles.cardDisabled}`} aria-disabled="true">
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
