import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import styles from "./page.module.css";

// Always check the database on request; never prerender a stale "ok".
export const dynamic = "force-dynamic";

async function databaseOk(): Promise<boolean> {
  try {
    await db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    // Show only ok/error. Never expose connection details or error text.
    return false;
  }
}

function environmentKey(): "production" | "preview" | "local" {
  const env = process.env.VERCEL_ENV;
  return env === "production" || env === "preview" ? env : "local";
}

export default async function HomePage() {
  const t = await getTranslations();
  const ok = await databaseOk();
  const env = environmentKey();

  return (
    <main className={styles.main}>
      <h1 className={styles.title}>{t("common.appName")}</h1>
      <p className={styles.subtitle}>{t("home.comingSoon")}</p>
      <dl className={styles.status}>
        <div>
          <dt>{t("home.environmentLabel")}</dt>
          <dd>{t(`home.env.${env}`)}</dd>
        </div>
        <div>
          <dt>{t("home.databaseLabel")}</dt>
          <dd data-ok={ok}>{ok ? t("home.databaseOk") : t("home.databaseError")}</dd>
        </div>
      </dl>
    </main>
  );
}
