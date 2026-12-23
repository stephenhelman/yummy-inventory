import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { loadReportSettings, loadStoreSettings } from "@/lib/admin/settings";
import { StoreOptionsForm } from "@/components/admin/StoreOptionsForm";
import admin from "../admin/admin.module.css";
import styles from "@/components/admin/settings.module.css";
import form from "@/components/admin/form.module.css";

export async function generateMetadata() {
  const t = await getTranslations("settings");
  return { title: t("title") };
}

/** "3:42 PM" in the store's time zone, or null if the zone name is not one this runtime knows. */
function storeTime(zone: string, locale: string): string | null {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(new Date());
  } catch {
    return null;
  }
}

export default async function SettingsPage() {
  const user = await requireUser("OWNER");
  const t = await getTranslations("settings");
  const locale = await getLocale();
  const [store, reports] = await Promise.all([loadStoreSettings(db, user.storeId), loadReportSettings(db, user.storeId)]);
  const time = storeTime(store.timezone, locale);

  return (
    <div className={admin.page}>
      <h1 className={admin.title}>{t("title")}</h1>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>{t("store.title")}</h2>
        <p className={styles.meta}>{store.name}</p>
        <div className={styles.panel}>
          <h3 className={styles.panelTitle}>{t("store.timezone")}</h3>
          <p className={styles.panelText}>{time ? t("store.timezoneNow", { zone: store.timezone, time }) : store.timezone}</p>
          <p className={form.hint}>{t("store.timezoneHint")}</p>
        </div>
        <StoreOptionsForm key={store.version} version={store.version} showParToStaff={store.showParToStaff} />
      </section>

      <ul className={admin.cards}>
        <li>
          <Link href="/settings/location" className={admin.card}>
            <span className={admin.cardTitle}>{t("cards.location.title")}</span>
            <span className={admin.cardText}>{t("cards.location.text")}</span>
            <span className={`${styles.status} ${store.geo ? styles.statusOn : styles.statusOff}`}>
              {store.geo ? t("cards.locationSet") : t("cards.locationNotSet")}
            </span>
          </Link>
        </li>
        <li>
          <Link href="/settings/reports" className={admin.card}>
            <span className={admin.cardTitle}>{t("cards.reports.title")}</span>
            <span className={admin.cardText}>{t("cards.reports.text")}</span>
            <span className={`${styles.status} ${reports.form.active ? styles.statusOn : styles.statusOff}`}>
              {reports.form.active ? t("cards.reportOn") : t("cards.reportOff")}
            </span>
          </Link>
        </li>
        <li>
          <Link href="/settings/qr" className={admin.card}>
            <span className={admin.cardTitle}>{t("cards.qr.title")}</span>
            <span className={admin.cardText}>{t("cards.qr.text")}</span>
          </Link>
        </li>
      </ul>
    </div>
  );
}
