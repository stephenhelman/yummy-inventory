import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { loadRecentCounts } from "@/lib/count/recent";
import { formatStore } from "@/lib/time";
import { RecentList } from "@/components/count/RecentList";

export async function generateMetadata() {
  const t = await getTranslations("count");
  return { title: t("recentTitle") };
}

export default async function RecentCountsPage() {
  const user = await requireUser();
  const days = await loadRecentCounts(db, user);
  return <RecentList key={user.id} userId={user.id} days={days} today={formatStore(new Date(), "yyyy-MM-dd")} />;
}
