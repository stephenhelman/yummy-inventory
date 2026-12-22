import { getTranslations } from "next-intl/server";
import { InstallInstructions } from "@/components/InstallInstructions";
import { LanguageSwitch } from "@/components/LanguageSwitch";
import styles from "./install.module.css";

// Public. The QR codes (Sprint 4) and the login screen point here.
export async function generateMetadata() {
  const t = await getTranslations("install");
  return { title: t("title") };
}

export default async function InstallPage() {
  const t = await getTranslations("install");
  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <header className={styles.header}>
          <h1 className={styles.title}>{t("title")}</h1>
          <p className={styles.subtitle}>{t("subtitle")}</p>
        </header>
        <InstallInstructions />
        <LanguageSwitch />
      </div>
    </main>
  );
}
