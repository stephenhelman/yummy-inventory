import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth/guard";

export default async function HomePage() {
  const user = await requireUser();
  const t = await getTranslations();
  return (
    <main style={{ display: "grid", gap: "0.5rem", padding: "1.5rem", textAlign: "center" }}>
      <h1>{t("common.appName")}</h1>
      <p>{t("home.signedInAs", { name: user.name })}</p>
      <p>{t("home.comingSoon")}</p>
    </main>
  );
}
