import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { loadCountCatalog } from "@/lib/count/catalog";
import { CountApp } from "@/components/count/CountApp";

export async function generateMetadata() {
  const t = await getTranslations("count");
  return { title: t("title") };
}

// One page for the whole count: every countable product is sent once, and the views (picker, location) are
// chosen by the URL hash on the phone. That also gives Sprint 6 a single route to cache.
export default async function CountPage() {
  const user = await requireUser();
  const catalog = await loadCountCatalog(db, user);
  // Keyed by user, so one person's drafts never show under another's name.
  return <CountApp key={user.id} userId={user.id} role={user.role} catalog={catalog} />;
}
