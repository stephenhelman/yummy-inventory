import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import styles from "./status.module.css";

// Deploy check: which environment this is and whether it can reach its own database.
// Public on purpose (Preview and Production are verified from here); it shows only
// ok/error and the environment name, never connection details.
export const dynamic = "force-dynamic";

async function databaseOk(): Promise<boolean> {
  try {
    await db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

function environmentKey(): "production" | "preview" | "local" {
  const env = process.env.VERCEL_ENV;
  return env === "production" || env === "preview" ? env : "local";
}

export default async function StatusPage() {
  const t = await getTranslations();
  const ok = await databaseOk();
  const env = environmentKey();

  return (
    // data-env / data-db are for scripts (npm run smoke:prod): they must read the same as the words on screen.
    <main className={styles.main} data-env={env} data-db={ok ? "ok" : "error"}>
      <h1 className={styles.title}>{t("common.appName")}</h1>
      <dl className={styles.status}>
        <div>
          <dt>{t("status.environment")}</dt>
          <dd>{t(`status.env.${env}`)}</dd>
        </div>
        <div>
          <dt>{t("status.database")}</dt>
          <dd data-ok={ok}>{ok ? t("status.ok") : t("status.error")}</dd>
        </div>
      </dl>
    </main>
  );
}
