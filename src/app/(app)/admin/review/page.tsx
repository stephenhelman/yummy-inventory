import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { loadReviewOrder, resumeId } from "@/lib/admin/products";
import styles from "@/components/admin/review.module.css";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("review.metaTitle") };
}

/** Review mode entry: resumes at the first product still in the queue. */
export default async function ReviewIndexPage() {
  const user = await requireUser("MANAGER");
  const t = await getTranslations("admin");
  const order = await loadReviewOrder(db, user.storeId);

  const first = order.find((p) => p.needsReview);
  if (first) redirect(`/admin/review/${first.id}`);

  const last = resumeId(order);
  return (
    <div className={styles.empty}>
      <h1>{last ? t("review.allDoneTitle") : t("review.noProductsTitle")}</h1>
      <p>{last ? t("review.allDoneText") : t("review.noProductsText")}</p>
      <div className={styles.emptyActions}>
        {order.length > 0 && (
          <Link href={`/admin/review/${order[0].id}`} className={styles.secondary}>
            {t("review.startOver")}
          </Link>
        )}
        <Link href="/admin" className={styles.primary}>
          {t("review.close")}
        </Link>
      </div>
    </div>
  );
}
