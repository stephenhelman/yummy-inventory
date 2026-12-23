import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { loadReportSettings, loadStoreSettings } from "@/lib/admin/settings";
import { ReportsForm } from "@/components/admin/ReportsForm";
import review from "@/components/admin/review.module.css";

export async function generateMetadata() {
  const t = await getTranslations("settings");
  return { title: t("reports.title") };
}

export default async function ReportSettingsPage() {
  const user = await requireUser("OWNER");
  const t = await getTranslations("settings");
  const [store, reports] = await Promise.all([loadStoreSettings(db, user.storeId), loadReportSettings(db, user.storeId)]);
  return (
    <div className={review.screen}>
      <header className={review.top}>
        <Link href="/settings" className={review.close}>
          {t("back")}
        </Link>
        <h1 className={review.title}>{t("reports.title")}</h1>
      </header>
      <ReportsForm key={reports.version} version={reports.version} initial={reports.form} timezone={store.timezone} />
    </div>
  );
}
