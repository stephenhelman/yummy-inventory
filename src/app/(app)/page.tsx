import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth/guard";

export default async function HomePage() {
  const user = await requireUser();
  const t = await getTranslations();
  return (
    <div style={{ display: "grid", gap: "0.5rem", textAlign: "center" }}>
      <h1>{t("common.appName")}</h1>
      <p>{t("home.signedInAs", { name: user.name })}</p>
      <Link
        href="/count"
        style={{ display: "grid", placeItems: "center", minHeight: "4rem", marginTop: "1rem", borderRadius: "var(--radius)", background: "var(--accent)", color: "#fff", fontSize: "1.25rem", fontWeight: 700, textDecoration: "none" }}
      >
        {t("home.count")}
      </Link>
    </div>
  );
}
