import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/auth/guard";
import { assignableRoles } from "@/lib/admin/user-rules";
import { UserForm } from "@/components/admin/UserForm";
import review from "@/components/admin/review.module.css";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("users.newTitle") };
}

export default async function NewUserPage() {
  const viewer = await requireUser("MANAGER");
  const t = await getTranslations("admin");
  const roles = assignableRoles(viewer.role);
  return (
    <div className={review.screen}>
      <header className={review.top}>
        <Link href="/admin/users" className={review.close}>
          {t("users.back")}
        </Link>
        <h1 className={review.title}>{t("users.newTitle")}</h1>
      </header>
      <UserForm mode="create" roles={roles} initial={{ name: "", role: roles[0], locale: "en", active: true, pin: "" }} />
    </div>
  );
}
