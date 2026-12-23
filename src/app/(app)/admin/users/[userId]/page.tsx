import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations, getLocale } from "next-intl/server";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/guard";
import { canManage } from "@/lib/auth/roles";
import { loadUserDetail, userToForm } from "@/lib/admin/users";
import { assignableRoles } from "@/lib/admin/user-rules";
import { UserForm } from "@/components/admin/UserForm";
import { UserActions } from "@/components/admin/UserActions";
import review from "@/components/admin/review.module.css";

export async function generateMetadata() {
  const t = await getTranslations("admin");
  return { title: t("users.editTitle") };
}

export default async function EditUserPage({ params }: { params: Promise<{ userId: string }> }) {
  const viewer = await requireUser("MANAGER");
  const { userId } = await params;
  const target = await loadUserDetail(db, viewer.storeId, userId);
  const isSelf = target?.id === viewer.id;
  // A manager cannot even open an owner's or another manager's record.
  if (!target || (!isSelf && !canManage(viewer.role, target.role))) notFound();
  const t = await getTranslations("admin");
  const locale = await getLocale();

  const roles = viewer.role === "OWNER" ? assignableRoles(viewer.role) : [target.role];
  return (
    <div className={review.screen}>
      <header className={review.top}>
        <Link href="/admin/users" className={review.close}>
          {t("users.back")}
        </Link>
        <h1 className={review.title}>{target.name}</h1>
      </header>
      {!isSelf && (
        <UserActions
          userId={target.id}
          name={target.name}
          role={target.role}
          locked={target.locked}
          lockedMinutes={target.lockedMinutes}
          locale={locale}
          devices={target.devices.map((d) => ({ id: d.id, label: d.label, boundAt: d.boundAt.toISOString(), lastSeenAt: d.lastSeenAt.toISOString() }))}
        />
      )}
      {isSelf && (
        <Link href="/account/pin" className={review.secondary}>
          {t("users.changeMyPin")}
        </Link>
      )}
      <UserForm
        key={`${target.id}-${target.updatedAt.toISOString()}`}
        mode="edit"
        id={target.id}
        version={target.updatedAt.toISOString()}
        initial={userToForm(target)}
        roles={roles}
        isSelf={isSelf}
        originalRole={target.role}
      />
    </div>
  );
}
