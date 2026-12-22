import { getTranslations } from "next-intl/server";
import styles from "./page.module.css";

export default async function HomePage() {
  const t = await getTranslations();
  return (
    <main className={styles.main}>
      <h1 className={styles.title}>{t("common.appName")}</h1>
      <p className={styles.subtitle}>{t("home.comingSoon")}</p>
    </main>
  );
}
